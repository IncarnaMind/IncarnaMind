import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, test, vi } from "vitest";
import {
  COMMON_FIELDS,
  durationBand,
  InvalidInputError,
  sentenceBand,
  USAGE_EVENTS,
  type UsageDataSender,
  type UsageEventFields,
  type UsageEventMessage,
} from "../../src/core";
import type { OwnAiRunner } from "../../src/core/adapters";
import { agentSocketPath } from "../../src/core/agents";
import { MIND_CONTENT_FIELD, type NoteTurnEvent } from "../../src/core/api";
import { createOutsideAiUsageTracker, DEFAULT_OUTSIDE_IDLE_MS } from "../../src/core/ownAiUsage";
import { InvalidUsageEventError, parseUsageEvent } from "../../src/core/usageEvents";
import { createCanvasFiles } from "../../src/main/canvasFiles";
import { decideProposals } from "../../src/shared/proposals";
import { agentSocketAnswers } from "../helpers/agentClients";
import { agentsAdapter, buildAgentShim, connectLegacyAgent } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import {
  createMemoryKeychain,
  createTempDataFolder,
  manualClock,
  nextEvent,
  startCore,
} from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { DECK, PLANS, SURVEY } from "../helpers/handedFiles";
import { connectToMind, removeCreatedTitle } from "../helpers/mindClient";
import { note, writeMind } from "../helpers/minds";
import { plainDeck } from "../helpers/pptx";

function fakeSender({ testerBuild = false } = {}) {
  const sent: UsageEventMessage[] = [];
  const sender: UsageDataSender = {
    service: { id: "https://analytics.example.com", name: "PostHog (analytics.example.com)" },
    testerBuild,
    appVersion: "1.2.3",
    setEnabled: () => undefined,
    capture: (message) => {
      sent.push(message);
    },
    captureOnce: () => undefined,
  };
  return { sender, sent };
}

const fieldsOf = (sent: readonly UsageEventMessage[], event: string) =>
  sent.filter((message) => message.event === event).map((message) => message.properties);

const structured = <T>(result: unknown): T => {
  const { isError, structuredContent, content } = result as {
    isError?: boolean;
    structuredContent?: unknown;
    content?: { text?: string }[];
  };
  expect(isError ?? false, content?.[0]?.text).toBe(false);
  return structuredContent as T;
};

async function citeQuote(
  agent: {
    callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<unknown>;
  },
  query: string,
  quote: string,
): Promise<string> {
  const { passages } = structured<{ passages: { passageId: string }[] }>(
    await agent.callTool({ name: "search", arguments: { query } }),
  );
  const { citations } = structured<{ citations: { cite: string | null }[] }>(
    await agent.callTool({
      name: "cite",
      arguments: { citations: passages.map(({ passageId }) => ({ passageId, quote })) },
    }),
  );
  const found = citations.find((each) => each.cite !== null)?.cite;
  if (!found) throw new Error(`No Passage holds "${quote}".`);
  return found;
}

describe("Own-AI usage data (#4048)", { timeout: 60_000 }, () => {
  beforeAll(async () => {
    await buildAgentShim();
  }, 60_000);

  test("bands bucket seconds and sentences without exact counts", () => {
    expect(durationBand(0)).toBe("under_5");
    expect(durationBand(4_999)).toBe("under_5");
    expect(durationBand(5_000)).toBe("5_15");
    expect(durationBand(14_999)).toBe("5_15");
    expect(durationBand(15_000)).toBe("15_60");
    expect(durationBand(59_999)).toBe("15_60");
    expect(durationBand(60_000)).toBe("60_300");
    expect(durationBand(299_999)).toBe("60_300");
    expect(durationBand(300_000)).toBe("over_300");

    expect(sentenceBand(0)).toBe("0");
    expect(sentenceBand(1)).toBe("1_5");
    expect(sentenceBand(5)).toBe("1_5");
    expect(sentenceBand(6)).toBe("6_20");
    expect(sentenceBand(20)).toBe("6_20");
    expect(sentenceBand(21)).toBe("21_50");
    expect(sentenceBand(50)).toBe("21_50");
    expect(sentenceBand(51)).toBe("over_50");
  });

  test("no field of any own-AI event can hold free text, and word_made is not in the catalog", async () => {
    expect(Object.keys(USAGE_EVENTS)).not.toContain("word_made");

    const connected: UsageEventFields<"ai_connected"> = {
      // @ts-expect-error: program must be from the closed list, not free text.
      program: "My Secret Agent",
    };
    const requestEnded: UsageEventFields<"ai_request_ended"> = {
      where: "note_conversation",
      program: "claude-code",
      outcome: "answered",
      // @ts-expect-error: duration is a band, not an exact number of seconds.
      duration: 12,
      wrote_note: true,
      made_note: false,
      carried_citations: true,
    };
    const checkRun: UsageEventFields<"check_run"> = {
      started_by: "button",
      program: "claude-code",
      // @ts-expect-error: sentences is a band, not an exact number.
      sentences: 14,
      outcome: "done",
      duration: "15_60",
      // @ts-expect-error: verdict counts are bands, not exact numbers.
      supported: 10,
      contradicted: "1_5",
      unsupported: "1_5",
      not_found: "1_5",
      not_checked: "0",
    };
    const fixApplied: UsageEventFields<"check_fix_applied"> = {
      // @ts-expect-error: way must be from the closed list, not free text.
      way: "custom_way",
    };
    const handed: UsageEventFields<"file_handed_over"> = {
      // @ts-expect-error: kind must be from the closed list, not a filename.
      kind: "Board_Deck_Q4.pptx",
      from: "outside_agent",
    };
    void [connected, requestEnded, checkRun, fixApplied, handed];

    const rejected: [string, unknown][] = [
      ["ai_connected", { program: "My Secret Agent" }],
      ["ai_connected", { program: "claude-code", first: true }],
      ["ai_connected", { program: "claude-code", name: "Claude" }],
      [
        "ai_request_ended",
        {
          where: "note_conversation",
          program: "claude-code",
          outcome: "answered",
          duration: 12,
          wrote_note: true,
          made_note: false,
          carried_citations: true,
        },
      ],
      [
        "ai_request_ended",
        {
          where: "note_conversation",
          program: "claude-code",
          outcome: "answered",
          duration: "5_15",
          wrote_note: true,
          made_note: false,
          carried_citations: true,
          prompt: "Draft the board memo",
        },
      ],
      [
        "check_run",
        {
          started_by: "button",
          program: "claude-code",
          sentences: 12,
          outcome: "done",
          duration: "15_60",
          supported: "6_20",
          contradicted: "1_5",
          unsupported: "0",
          not_found: "0",
          not_checked: "0",
        },
      ],
      [
        "check_run",
        {
          started_by: "button",
          program: "claude-code",
          sentences: "6_20",
          outcome: "done",
          duration: "15_60",
          supported: 10,
          contradicted: "1_5",
          unsupported: "0",
          not_found: "0",
          not_checked: "0",
        },
      ],
      [
        "check_run",
        {
          started_by: "button",
          program: "claude-code",
          sentences: "6_20",
          outcome: "done",
          duration: "15_60",
          supported: "6_20",
          contradicted: "1_5",
          unsupported: "0",
          not_found: "0",
          not_checked: "0",
          title: "Secret Note",
        },
      ],
      ["check_mark_opened", { sentence: "The north quay holds 42 boats." }],
      ["check_fix_applied", {}],
      ["check_fix_applied", { way: "free text" }],
      ["check_fix_applied", { way: "in_app", replacement: "19 boats" }],
      ["file_handed_over", { kind: "/Users/alice/Deck.pptx", from: "outside_agent" }],
      ["file_handed_over", { kind: "pptx", from: "outside_agent", title: "Harbour review" }],
    ];
    for (const [event, fields] of rejected) {
      expect(() => parseUsageEvent(event, fields), `${event} ${JSON.stringify(fields)}`).toThrow(
        InvalidUsageEventError,
      );
    }

    const core = startCore(await createTempDataFolder(), { usageData: fakeSender().sender });
    try {
      await expect(
        core.recordUsage({
          event: "check_mark_opened",
          fields: { title: "Secret" },
        } as never),
      ).rejects.toThrow(InvalidInputError);
      await expect(
        core.recordUsage({
          event: "check_fix_applied",
          fields: { text: "Secret" },
        } as never),
      ).rejects.toThrow(InvalidInputError);
      await expect(
        core.recordUsage({
          event: "check_fix_applied",
          fields: { way: "free text" },
        } as never),
      ).rejects.toThrow(InvalidInputError);
    } finally {
      core.close();
    }
  });

  test.each([true])(
    "with consent on: ai_connected, ai_request_ended, check_run, check_mark_opened, check_fix_applied, file_handed_over and save_as_word (mind_exported) (conversation files %s)",
    async (conversationFiles) => {
      const clock = manualClock("2026-11-01T12:00:00.000Z");
      const dataDir = await createTempDataFolder();
      const sources = await createSourceFolder();
      const files = await createSourceFolder();
      const outputDir = await createTempDataFolder();
      const socketPath = agentSocketPath(dataDir, process.platform);
      const { sender, sent } = fakeSender();
      let mode: "write" | "new-note" | "check-in-conv" | "hand-over" | "stop" | "fail" = "write";
      let stopReached: (() => void) | null = null;
      const waitingStop = new Promise<void>((resolve) => {
        stopReached = resolve;
      });

      const convFolders = await realpath(await createSourceFolder());
      const ownAi: OwnAiRunner = {
        installed: async (client) => client === "claude-code",
        status: async () => ({ kind: "ready", version: "2.0.0" }),
        folder: async (key: string) => join(convFolders, key),
        choosesModes: (client: string) => client === "claude-code",
        purge: async () => true,
        run: async (request) => {
          request.started?.();
          const agent = await connectLegacyAgent(request.server);
          try {
            // Button-started sealed check (`checkWithOwnAi`).
            if (Array.isArray(request.tools) && request.tools.includes("check_mind_yourself")) {
              const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
              const task = structured<{
                task: string;
                sentences: { n: number; text: string }[];
              }>(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
              const cite1 = await citeQuote(agent, "north quay", "The north quay holds 42 boats");
              const cite2 = await citeQuote(agent, "south quay", "the south quay holds 19 boats");
              clock.advance(20_000);
              structured(
                await agent.callTool({
                  name: "report_check",
                  arguments: {
                    mindId,
                    task: task.task,
                    results: [
                      {
                        n: 1,
                        verdict: "supported",
                        cites: [cite1],
                        explanation: "Matches the survey.",
                      },
                      {
                        n: 2,
                        verdict: "contradicted",
                        cites: [cite2],
                        explanation: "Survey says 19 boats, not 17.",
                      },
                      {
                        n: 3,
                        verdict: "not found",
                        cites: [],
                        explanation: "No document mentions dolphins.",
                      },
                    ],
                  },
                }),
              );
              return { kind: "finished", reply: "Checked." };
            }
            // Note conversation turns.
            const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
            const filesFolder = filesFolderOf(request);
            if (mode === "write") {
              const read = structured<{ version: string }>(
                await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
              );
              const text = conversationFiles
                ? "The north quay holds 42 boats."
                : `The north quay holds 42 boats. ${await citeQuote(agent, "north quay", "The north quay holds 42 boats")}`;
              structured(
                await agent.callTool({
                  name: "propose_changes",
                  arguments: {
                    mindId,
                    version: read.version,
                    changes: [{ paragraph: "¶1+", text }],
                  },
                }),
              );
              clock.advance(8_000);
              return { kind: "finished", reply: "Updated the note." };
            }
            if (mode === "new-note") {
              structured(
                await agent.callTool({
                  name: "create_mind",
                  arguments: {
                    title: "Fresh Summary",
                    markdown: "A quick standalone summary without citations.",
                  },
                }),
              );
              clock.advance(2_000);
              return { kind: "finished", reply: "Created Fresh Summary." };
            }
            if (mode === "check-in-conv") {
              const task = structured<{ task: string; sentences: { n: number }[] }>(
                await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
              );
              const cite = filesFolder
                ? await fileCitation(filesFolder, "The north quay holds 42 boats")
                : await citeQuote(agent, "north quay", "The north quay holds 42 boats");
              expect(cite).not.toBeNull();
              clock.advance(6_000);
              structured(
                await agent.callTool({
                  name: "report_check",
                  arguments: {
                    mindId,
                    task: task.task,
                    results: [
                      {
                        n: 1,
                        verdict: "supported",
                        cites: [cite],
                        explanation: "Matches the survey.",
                      },
                    ],
                  },
                }),
              );
              return { kind: "finished", reply: "Checked inside conversation." };
            }
            if (mode === "hand-over") {
              const rawFolder = filesFolder ?? join(convFolders, request.conversation?.key ?? "");
              await mkdir(rawFolder, { recursive: true });
              const folder = await realpath(rawFolder);
              const deckPath = join(folder, "Conv deck.pptx");
              await writeFile(
                deckPath,
                plainDeck([{ title: "Conv deck" }, { lines: ["The north quay holds 42 boats."] }]),
              );
              structured(
                await agent.callTool({ name: "hand_over_file", arguments: { path: deckPath } }),
              );
              return { kind: "finished", reply: "Handed over the deck." };
            }
            if (mode === "stop") {
              stopReached?.();
              await new Promise<void>((resolve) => {
                if (request.signal.aborted) resolve();
                else request.signal.addEventListener("abort", () => resolve(), { once: true });
              });
              return { kind: "finished", reply: "" };
            }
            return { kind: "failed", reason: "service" };
          } finally {
            await agent.close();
          }
        },
      };

      const filesAdapters = await ownAiWithFiles(ownAi, conversationFiles);
      const baseFolder = filesAdapters.ownAi.folder;
      const core = startCore(dataDir, {
        now: clock.now,
        keychain: createMemoryKeychain(),
        usageData: sender,
        agents: await agentsAdapter(dataDir),
        ...filesAdapters,
        ownAi: {
          ...filesAdapters.ownAi,
          ...(baseFolder && {
            folder: async (key: string) => {
              const dir = await baseFolder(key);
              if (!dir) return null;
              await mkdir(dir, { recursive: true });
              return realpath(dir);
            },
          }),
        },
        canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
        createChatModel: () => checkingModel(PLANS),
        paths: { documents: outputDir },
      });
      try {
        await core.updatePrivacySettings({ usageData: true });
        await core.setOutputLocation(outputDir);
        await core.setAgentsEnabled(true);
        await agentSocketAnswers(socketPath);

        const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
        const added = await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour survey.md", SURVEY),
        ]);
        for (const document of added) await core.assignDocumentGroup(document.id, coast.id);

        // 1. ai_connected: known programs and unknown client -> "other".
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [coast.id],
          propose: true,
        });
        const codex = await core.connectAgent({
          name: "Codex",
          client: "codex",
          folderIds: [coast.id],
          propose: false,
        });
        const custom = await core.connectAgent({
          name: "Custom MCP",
          folderIds: [coast.id],
          propose: false,
        });
        expect(fieldsOf(sent, "ai_connected")).toEqual([
          expect.objectContaining({ program: "claude-code" }),
          expect.objectContaining({ program: "codex" }),
          expect.objectContaining({ program: "other" }),
        ]);
        await core.disconnectAgent(custom.pairing.id);

        // Set up a Note in Coast for Note conversation & button Check.
        const mind = await core.createMind({ title: "Harbour memo", folderId: coast.id });
        const mindClient = await connectToMind(core, mind.id);
        writeMind(mindClient, [
          note("The north quay holds 42 boats."),
          note("The south quay holds 17 boats."),
          note("Dolphins visit the outer breakwater."),
        ]);
        await mindClient.settled();
        mindClient.doc.destroy();

        // 2. check_run (started_by: "button", own AI).
        const checkDone = nextEvent(core, "agents.ownCheck");
        const started = await core.checkWithOwnAi(mind.id, claude.pairing.id);
        expect(started.kind).toBe("started");
        expect((await checkDone).outcome).toBe("landed");
        expect(fieldsOf(sent, "check_run")).toEqual([
          expect.objectContaining({
            started_by: "button",
            program: "claude-code",
            sentences: "1_5",
            outcome: "done",
            duration: "15_60",
            supported: "1_5",
            contradicted: "1_5",
            unsupported: "0",
            not_found: "1_5",
            not_checked: "0",
          }),
        ]);

        // 3. ai_request_ended (where: "note_conversation"): write with citations, new note, check in conv, hand over, stop, fail.
        const waitTurnEnd = () =>
          new Promise<NoteTurnEvent>((resolve) => {
            const off = core.on("agents.noteTurn", (ev) => {
              if (ev.state !== "working") {
                off();
                resolve(ev);
              }
            });
          });

        // 3a. Write into existing Note with citations (8s -> 5_15).
        mode = "write";
        let done = waitTurnEnd();
        const ask1 = await core.askInNote({
          mindId: mind.id,
          pairingId: claude.pairing.id,
          words: "Add the north quay boat count.",
        });
        expect(ask1.kind).toBe("started");
        expect(await done).toMatchObject({ state: "landed", problem: null });

        // 3b. Make a new Note without citations (2s -> under_5).
        mode = "new-note";
        done = waitTurnEnd();
        await core.askInNote({
          mindId: mind.id,
          pairingId: claude.pairing.id,
          conversationId: ask1.kind === "started" ? ask1.conversationId : undefined,
          words: "Create a standalone summary note.",
        });
        expect((await done).state).toBe("landed");

        // 3c. Run check_mind_yourself + report_check inside conversation on a fresh Note.
        const checkNote = await core.createMind({ title: "Conv check note", folderId: coast.id });
        const checkNoteClient = await connectToMind(core, checkNote.id);
        writeMind(checkNoteClient, [note("The north quay holds 42 boats.")]);
        await checkNoteClient.settled();
        checkNoteClient.doc.destroy();
        mode = "check-in-conv";
        done = waitTurnEnd();
        await core.askInNote({
          mindId: checkNote.id,
          pairingId: claude.pairing.id,
          words: "Check this note.",
        });
        expect((await done).state).toBe("landed");

        // 3d. Hand over a file from a Note conversation.
        mode = "hand-over";
        done = waitTurnEnd();
        await core.askInNote({
          mindId: mind.id,
          pairingId: claude.pairing.id,
          words: "Make a deck and hand it over.",
        });
        expect((await done).state).toBe("landed");

        // 3e. Stop a turn mid-flight -> outcome: "stopped".
        mode = "stop";
        const stoppedEv = waitTurnEnd();
        const stopAsk = await core.askInNote({
          mindId: mind.id,
          pairingId: claude.pairing.id,
          words: "Take a while.",
        });
        await waitingStop;
        if (stopAsk.kind === "started") await core.stopInNote(stopAsk.conversationId);
        expect((await stoppedEv).state).toBe("stopped");

        // 3f. Failed turn -> outcome: "failed".
        mode = "fail";
        const failedEv = waitTurnEnd();
        await core.askInNote({
          mindId: mind.id,
          pairingId: claude.pairing.id,
          words: "Trigger failure.",
        });
        expect((await failedEv).state).toBe("failed");

        const convRequests = fieldsOf(sent, "ai_request_ended").filter(
          (each) => each.where === "note_conversation",
        );
        expect(convRequests).toEqual([
          expect.objectContaining({
            where: "note_conversation",
            program: "claude-code",
            outcome: "answered",
            duration: "5_15",
            wrote_note: true,
            made_note: false,
            carried_citations: !conversationFiles,
          }),
          expect.objectContaining({
            where: "note_conversation",
            program: "claude-code",
            outcome: "answered",
            duration: "under_5",
            wrote_note: false,
            made_note: true,
            carried_citations: false,
          }),
          expect.objectContaining({
            where: "note_conversation",
            program: "claude-code",
            outcome: "answered",
            duration: "5_15",
            wrote_note: false,
            made_note: false,
            carried_citations: false,
          }),
          expect.objectContaining({
            where: "note_conversation",
            program: "claude-code",
            outcome: "answered",
            wrote_note: false,
            made_note: false,
            carried_citations: false,
          }),
          expect.objectContaining({
            where: "note_conversation",
            program: "claude-code",
            outcome: "stopped",
          }),
          expect.objectContaining({
            where: "note_conversation",
            program: "claude-code",
            outcome: "failed",
          }),
        ]);

        // Conversation check_run emitted once with started_by: "conversation".
        expect(
          fieldsOf(sent, "check_run").filter((each) => each.started_by === "conversation"),
        ).toEqual([
          expect.objectContaining({
            started_by: "conversation",
            program: "claude-code",
            sentences: "1_5",
            outcome: "done",
            duration: "5_15",
            supported: "1_5",
            contradicted: "0",
            unsupported: "0",
            not_found: "0",
            not_checked: "0",
          }),
        ]);

        // 4. Outside agent: create_mind with citations, hand_over_file (+ poll dedup), save_as_word (mind_exported), outside check_run, and refused write.
        const provider = await core.saveChatProvider({ kind: "ollama", modelId: "test" });
        await core.updateSettings({
          user: { chatModel: { providerId: provider.id, modelId: "test" } },
        });

        const outsideWriter = await connectLegacyAgent(claude.launch);
        const outsideCite = await citeQuote(
          outsideWriter,
          "north quay",
          "The north quay holds 42 boats",
        );
        const created = structured<{ mindId: string }>(
          await outsideWriter.callTool({
            name: "create_mind",
            arguments: {
              title: "Outside Note",
              folderId: coast.id,
              markdown: `The north quay holds 42 boats. ${outsideCite}`,
            },
          }),
        );

        await removeCreatedTitle(core, created.mindId, "Outside Note");

        // Outside agent checks the Note it created -> started_by: "outside_agent".
        const outsideTask = structured<{ task: string }>(
          await outsideWriter.callTool({
            name: "check_mind_yourself",
            arguments: { mindId: created.mindId },
          }),
        );
        clock.advance(4_000);
        structured(
          await outsideWriter.callTool({
            name: "report_check",
            arguments: {
              mindId: created.mindId,
              task: outsideTask.task,
              results: [
                {
                  n: 1,
                  verdict: "supported",
                  cites: [outsideCite],
                  explanation: "Matches the survey.",
                },
              ],
            },
          }),
        );

        // Outside agent runs in-app check_mind on a Note it created -> program: "in-app".
        const inAppOutsideCreated = structured<{ mindId: string }>(
          await outsideWriter.callTool({
            name: "create_mind",
            arguments: {
              title: "In-app outside check",
              folderId: coast.id,
              markdown: "The north quay holds 42 boats.",
            },
          }),
        );
        await removeCreatedTitle(core, inAppOutsideCreated.mindId, "In-app outside check");
        structured(
          await outsideWriter.callTool({
            name: "check_mind",
            arguments: { mindId: inAppOutsideCreated.mindId },
          }),
        );

        // hand_over_file from outside agent (and identical-bytes poll must NOT double-count!).
        // Note: the automatic background check on the handed-over file must NOT emit check_run!
        const checkCountBeforeHandOver = fieldsOf(sent, "check_run").length;
        const deckFile = join(files, "Outside deck.pptx");
        await writeFile(deckFile, DECK);
        structured(
          await outsideWriter.callTool({
            name: "hand_over_file",
            arguments: { path: deckFile, folderId: coast.id },
          }),
        );
        structured(
          await outsideWriter.callTool({
            name: "hand_over_file",
            arguments: { path: deckFile, folderId: coast.id },
          }),
        );
        expect(fieldsOf(sent, "check_run")).toHaveLength(checkCountBeforeHandOver);

        // save_as_word -> covered by mind_exported (format: "docx", questions: false), not a new event.
        structured(
          await outsideWriter.callTool({
            name: "save_as_word",
            arguments: { mindId: created.mindId },
          }),
        );
        await outsideWriter.close();

        // Refused outside agent write (read-only Codex pairing).
        const outsideReadOnly = await connectLegacyAgent(codex.launch);
        const refused = await outsideReadOnly.callTool({
          name: "create_mind",
          arguments: { title: "Denied", folderId: coast.id, markdown: "Cannot write." },
        });
        expect((refused as { isError?: boolean }).isError).toBe(true);
        await outsideReadOnly.close();

        // Wait briefly for socket close handlers to flush outside bursts.
        await new Promise((resolve) => setTimeout(resolve, 100));

        expect(
          fieldsOf(sent, "ai_request_ended").filter((each) => each.where === "outside_agent"),
        ).toEqual([
          expect.objectContaining({
            where: "outside_agent",
            program: "claude-code",
            outcome: "answered",
            wrote_note: false,
            made_note: true,
            carried_citations: true,
          }),
          expect.objectContaining({
            where: "outside_agent",
            program: "codex",
            outcome: "refused",
            wrote_note: false,
            made_note: false,
            carried_citations: false,
          }),
        ]);

        expect(
          fieldsOf(sent, "check_run").filter((each) => each.started_by === "outside_agent"),
        ).toEqual([
          expect.objectContaining({
            started_by: "outside_agent",
            program: "claude-code",
            sentences: "1_5",
            outcome: "done",
            duration: "under_5",
            supported: "1_5",
            contradicted: "0",
            unsupported: "0",
            not_found: "0",
            not_checked: "0",
          }),
          expect.objectContaining({
            started_by: "outside_agent",
            program: "in-app",
            sentences: "1_5",
            outcome: "done",
            supported: "1_5",
            contradicted: "0",
            unsupported: "0",
            not_found: "0",
            not_checked: "0",
          }),
        ]);

        expect(fieldsOf(sent, "file_handed_over")).toEqual([
          expect.objectContaining({ kind: "pptx", from: "note_conversation" }),
          expect.objectContaining({ kind: "pptx", from: "outside_agent" }),
        ]);

        expect(fieldsOf(sent, "mind_exported")).toEqual([
          expect.objectContaining({ format: "docx", questions: false }),
        ]);

        // 5. check_mark_opened and check_fix_applied via core.recordUsage.
        await core.recordUsage({ event: "check_mark_opened", fields: {} });
        await core.recordUsage({ event: "check_fix_applied", fields: { way: "in_app" } });
        expect(fieldsOf(sent, "check_mark_opened")).toHaveLength(1);
        expect(fieldsOf(sent, "check_fix_applied")).toEqual([
          expect.objectContaining({ way: "in_app" }),
        ]);

        // Every single sent message strictly matches the catalog and contains zero user content.
        for (const message of sent) {
          expect(Object.keys(message.properties).sort()).toEqual(
            [...Object.keys(USAGE_EVENTS[message.event]), ...Object.keys(COMMON_FIELDS)].sort(),
          );
          const eventFields = Object.fromEntries(
            Object.keys(USAGE_EVENTS[message.event]).map((key) => [key, message.properties[key]]),
          );
          expect(() => parseUsageEvent(message.event, eventFields)).not.toThrow();
        }
        const serialized = JSON.stringify(sent);
        for (const secret of [
          "Harbour",
          "Fresh Summary",
          "Outside Note",
          "Conv deck",
          "Outside deck",
          "north quay",
          "Dolphins",
          dataDir,
          files,
        ]) {
          expect(serialized).not.toContain(secret);
        }
      } finally {
        core.close();
      }
    },
  );

  test("with consent off or in local mode, no own-AI event is sent", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const files = await createSourceFolder();
    const socketPath = agentSocketPath(dataDir, process.platform);
    const { sender, sent } = fakeSender();
    const ownAi: OwnAiRunner = {
      installed: async () => true,
      status: async () => ({ kind: "ready", version: "2.0.0" }),
      choosesModes: (client: string) => client === "claude-code",
      purge: async () => true,
      run: async (request) => {
        request.started?.();
        return { kind: "finished", reply: "Done." };
      },
    };
    const core = startCore(dataDir, {
      keychain: createMemoryKeychain(),
      usageData: sender,
      agents: await agentsAdapter(dataDir),
      ownAi,
      canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
    });
    try {
      // Consent off (default on release build).
      await core.setAgentsEnabled(true);
      await agentSocketAnswers(socketPath);
      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const added = await addAndProcess(core, [
        await writeSourceFile(sources, "Harbour survey.md", SURVEY),
      ]);
      for (const document of added) await core.assignDocumentGroup(document.id, coast.id);
      const claude = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [coast.id],
        propose: true,
      });
      const mind = await core.createMind({ title: "Quiet memo", folderId: coast.id });
      const done = new Promise<NoteTurnEvent>((resolve) => {
        const off = core.on("agents.noteTurn", (ev) => {
          if (ev.state !== "working") {
            off();
            resolve(ev);
          }
        });
      });
      const quietAsk = await core.askInNote({
        mindId: mind.id,
        pairingId: claude.pairing.id,
        words: "Say hello.",
      });
      expect(quietAsk.kind).toBe("started");
      expect(await done).toMatchObject({ state: "landed", problem: null });

      const agent = await connectLegacyAgent(claude.launch);
      const deckFile = join(files, "Quiet deck.pptx");
      await writeFile(deckFile, DECK);
      structured(
        await agent.callTool({
          name: "hand_over_file",
          arguments: { path: deckFile, folderId: coast.id },
        }),
      );
      await agent.close();
      await core.recordUsage({ event: "check_mark_opened", fields: {} });
      await core.recordUsage({ event: "check_fix_applied", fields: { way: "in_app" } });

      expect(sent).toEqual([]);

      // Turn consent on, then turn local mode on -> usage data stops and sends nothing.
      await core.updatePrivacySettings({ usageData: true });
      await core.setLocalOnly(true);
      const before = sent.length;
      await core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [coast.id],
        propose: false,
      });
      await core.recordUsage({ event: "check_mark_opened", fields: {} });
      await core.recordUsage({ event: "check_fix_applied", fields: { way: "in_app" } });
      expect(sent).toHaveLength(before);
    } finally {
      core.close();
    }
  });

  test("button Check emits check_run for both in-app models and link-route outside checks without spurious outside request bursts", async () => {
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const socketPath = agentSocketPath(dataDir, process.platform);
    const clock = manualClock("2026-04-15T10:00:00.000Z");
    const { sender, sent } = fakeSender();
    const core = startCore(dataDir, {
      now: clock.now,
      keychain: createMemoryKeychain(),
      usageData: sender,
      agents: await agentsAdapter(dataDir),
      canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
      createChatModel: () => checkingModel(PLANS),
    });
    try {
      await core.updatePrivacySettings({ usageData: true });
      await core.setAgentsEnabled(true);
      await agentSocketAnswers(socketPath);

      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const added = await addAndProcess(core, [
        await writeSourceFile(sources, "Harbour survey.md", SURVEY),
      ]);
      for (const document of added) await core.assignDocumentGroup(document.id, coast.id);

      const provider = await core.saveChatProvider({ kind: "ollama", modelId: "local-check" });
      await core.updateSettings({
        user: { chatModel: { providerId: provider.id, modelId: "local-check" } },
      });

      // 1. In-app model Check button.
      const inAppMind = await core.createMind({ title: "In-app check", folderId: coast.id });
      const inAppClient = await connectToMind(core, inAppMind.id);
      writeMind(inAppClient, [
        note("The north quay holds 42 boats."),
        note("The south quay holds 17 boats."),
      ]);
      await inAppClient.settled();
      inAppClient.doc.destroy();

      await core.checkMind({
        mindId: inAppMind.id,
        requestId: "req-in-app-check",
        mode: "all",
      });

      expect(fieldsOf(sent, "check_run")).toEqual([
        expect.objectContaining({
          started_by: "button",
          program: "in-app",
          sentences: "1_5",
          outcome: "done",
          supported: "1_5",
          contradicted: "1_5",
          unsupported: "0",
          not_found: "0",
          not_checked: "0",
        }),
      ]);

      // 2. Link-route Check button (`askAgent({ ask: { kind: "check" } })`).
      const claude = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [coast.id],
        propose: true,
      });
      const linkMind = await core.createMind({ title: "Link check", folderId: coast.id });
      const linkClient = await connectToMind(core, linkMind.id);
      writeMind(linkClient, [note("The north quay holds 42 boats.")]);
      await linkClient.settled();
      linkClient.doc.destroy();

      await core.askAgent({
        pairingId: claude.pairing.id,
        mindId: linkMind.id,
        ask: { kind: "check" },
      });

      const agent = await connectLegacyAgent(claude.launch);
      structured(await agent.callTool({ name: "read_request", arguments: {} }));
      const task = structured<{ task: string }>(
        await agent.callTool({ name: "check_mind_yourself", arguments: { mindId: linkMind.id } }),
      );
      const cite = await citeQuote(agent, "north quay", "The north quay holds 42 boats");
      clock.advance(12_000);
      structured(
        await agent.callTool({
          name: "report_check",
          arguments: {
            mindId: linkMind.id,
            task: task.task,
            results: [
              {
                n: 1,
                verdict: "supported",
                cites: [cite],
                explanation: "Matches the survey.",
              },
            ],
          },
        }),
      );
      await agent.close();
      await new Promise((resolve) => setTimeout(resolve, 100));

      expect(fieldsOf(sent, "check_run")).toHaveLength(2);
      expect(fieldsOf(sent, "check_run")[1]).toEqual(
        expect.objectContaining({
          started_by: "button",
          program: "claude-code",
          sentences: "1_5",
          outcome: "done",
          duration: "5_15",
          supported: "1_5",
          contradicted: "0",
          unsupported: "0",
          not_found: "0",
          not_checked: "0",
        }),
      );
      expect(fieldsOf(sent, "ai_request_ended")).toEqual([]);
    } finally {
      core.close();
    }
  });

  test("setUpAgent emits ai_connected once for a new pairing and not on repeat", async () => {
    const dataDir = await createTempDataFolder();
    const home = await createTempDataFolder();
    const applications = await createTempDataFolder();
    const commands = await createTempDataFolder();
    const tempDir = await createTempDataFolder();
    const { sender, sent } = fakeSender();
    const shim = await buildAgentShim();
    await mkdir(join(home, ".codex"), { recursive: true });
    const core = startCore(dataDir, {
      keychain: createMemoryKeychain(),
      usageData: sender,
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      agents: {
        ...(await agentsAdapter(dataDir)),
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
      },
    });
    try {
      await core.updatePrivacySettings({ usageData: true });
      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const first = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
      const second = await core.setUpAgent({ client: "codex", folderIds: [coast.id] });
      expect(second.pairing.id).toBe(first.pairing.id);
      expect(fieldsOf(sent, "ai_connected")).toEqual([
        expect.objectContaining({ program: "codex" }),
      ]);
    } finally {
      core.close();
    }
  });

  test.each([true])(
    "toggling usage data off or turning it on mid-run drops in-flight usage for all three starters (conversation files %s)",
    async (conversationFiles) => {
      const clock = manualClock("2026-11-02T10:00:00.000Z");
      const dataDir = await createTempDataFolder();
      const sources = await createSourceFolder();
      const socketPath = agentSocketPath(dataDir, process.platform);
      const { sender, sent } = fakeSender();

      let pauseReached: (() => void) | null = null;
      let releasePause: (() => void) | null = null;
      const armPause = () => {
        const reached = new Promise<void>((resolve) => {
          pauseReached = resolve;
        });
        const released = new Promise<void>((resolve) => {
          releasePause = resolve;
        });
        return { reached, released, release: () => releasePause?.() };
      };
      let gate = armPause();

      const ownAi: OwnAiRunner = {
        installed: async (client) => client === "claude-code",
        status: async () => ({ kind: "ready", version: "2.0.0" }),
        choosesModes: () => true,
        purge: async () => true,
        run: async (request) => {
          request.started?.();
          const agent = await connectLegacyAgent(request.server);
          try {
            const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
            const task = structured<{ task: string }>(
              await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }),
            );
            const filesFolder = filesFolderOf(request);
            const cite = filesFolder
              ? await fileCitation(filesFolder, "The north quay holds 42 boats")
              : await citeQuote(agent, "north quay", "The north quay holds 42 boats");
            expect(cite).not.toBeNull();
            pauseReached?.();
            await gate.released;
            clock.advance(6_000);
            structured(
              await agent.callTool({
                name: "report_check",
                arguments: {
                  mindId,
                  task: task.task,
                  results: [
                    {
                      n: 1,
                      verdict: "supported",
                      cites: [cite],
                      explanation: "Matches the survey.",
                    },
                  ],
                },
              }),
            );
            return { kind: "finished", reply: "Checked." };
          } finally {
            await agent.close();
          }
        },
      };

      const core = startCore(dataDir, {
        now: clock.now,
        keychain: createMemoryKeychain(),
        usageData: sender,
        agents: await agentsAdapter(dataDir),
        ...(await ownAiWithFiles(ownAi, conversationFiles)),
        canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
      });
      try {
        await core.setAgentsEnabled(true);
        await agentSocketAnswers(socketPath);
        const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
        const added = await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour survey.md", SURVEY),
        ]);
        for (const document of added) await core.assignDocumentGroup(document.id, coast.id);
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [coast.id],
          propose: true,
        });

        const makeNote = async (title: string) => {
          const mind = await core.createMind({ title, folderId: coast.id });
          const client = await connectToMind(core, mind.id);
          writeMind(client, [note("The north quay holds 42 boats.")]);
          await client.settled();
          client.doc.destroy();
          return mind;
        };
        const waitTurnEnd = () =>
          new Promise<NoteTurnEvent>((resolve) => {
            const off = core.on("agents.noteTurn", (ev) => {
              if (ev.state !== "working") {
                off();
                resolve(ev);
              }
            });
          });

        for (const scenario of ["off-to-on", "on-off-on"] as const) {
          // 1. Button check (`checkWithOwnAi`).
          const btnMind = await makeNote(`Button ${scenario}`);
          await core.updatePrivacySettings({ usageData: scenario === "on-off-on" });
          gate = armPause();
          const btnDone = nextEvent(core, "agents.ownCheck");
          expect((await core.checkWithOwnAi(btnMind.id, claude.pairing.id)).kind).toBe("started");
          await gate.reached;
          if (scenario === "on-off-on") await core.updatePrivacySettings({ usageData: false });
          await core.updatePrivacySettings({ usageData: true });
          gate.release();
          expect((await btnDone).outcome).toBe("landed");

          // 2. Conversation turn + check (`askInNote`).
          const convMind = await makeNote(`Conv ${scenario}`);
          await core.updatePrivacySettings({ usageData: scenario === "on-off-on" });
          gate = armPause();
          const turnDone = waitTurnEnd();
          const started = await core.askInNote({
            mindId: convMind.id,
            pairingId: claude.pairing.id,
            words: "Check this note.",
          });
          expect(started.kind).toBe("started");
          await gate.reached;
          if (scenario === "on-off-on") await core.updatePrivacySettings({ usageData: false });
          await core.updatePrivacySettings({ usageData: true });
          gate.release();
          expect((await turnDone).state).toBe("landed");

          // 3. Outside agent burst + check.
          await core.updatePrivacySettings({ usageData: scenario === "on-off-on" });
          const agent = await connectLegacyAgent(claude.launch);
          const cite = await citeQuote(agent, "north quay", "The north quay holds 42 boats");
          const outsideNote = structured<{ mindId: string }>(
            await agent.callTool({
              name: "create_mind",
              arguments: {
                title: `Mid ${scenario}`,
                folderId: coast.id,
                markdown: "The north quay holds 42 boats.",
              },
            }),
          );
          const task = structured<{ task: string }>(
            await agent.callTool({
              name: "check_mind_yourself",
              arguments: { mindId: outsideNote.mindId },
            }),
          );
          if (scenario === "on-off-on") await core.updatePrivacySettings({ usageData: false });
          await core.updatePrivacySettings({ usageData: true });
          clock.advance(4_000);
          structured(
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId: outsideNote.mindId,
                task: task.task,
                results: [
                  { n: 1, verdict: "supported", cites: [cite], explanation: "Matches the survey." },
                ],
              },
            }),
          );
          await agent.close();
          await new Promise((resolve) => setTimeout(resolve, 100));
        }

        expect(fieldsOf(sent, "check_run")).toEqual([]);
        expect(fieldsOf(sent, "ai_request_ended")).toEqual([]);
      } finally {
        core.close();
      }
    },
  );

  test("reading check results with check_mind_yourself emits no check_run and leaves later outside requests tracked", async () => {
    const clock = manualClock("2026-11-03T10:00:00.000Z");
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const socketPath = agentSocketPath(dataDir, process.platform);
    const { sender, sent } = fakeSender();
    const ownAi: OwnAiRunner = {
      installed: async (client) => client === "claude-code",
      status: async () => ({ kind: "ready", version: "2.0.0" }),
      choosesModes: () => true,
      purge: async () => true,
      run: async (request) => {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          structured(await agent.callTool({ name: "check_mind_yourself", arguments: { mindId } }));
          clock.advance(2_000);
          return { kind: "finished", reply: "Everything is already checked." };
        } finally {
          await agent.close();
        }
      },
    };
    const core = startCore(dataDir, {
      now: clock.now,
      keychain: createMemoryKeychain(),
      usageData: sender,
      agents: await agentsAdapter(dataDir),
      ownAi,
      canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
      createChatModel: () => checkingModel(PLANS),
    });
    try {
      await core.updatePrivacySettings({ usageData: true });
      await core.setAgentsEnabled(true);
      await agentSocketAnswers(socketPath);
      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const added = await addAndProcess(core, [
        await writeSourceFile(sources, "Harbour survey.md", SURVEY),
      ]);
      for (const document of added) await core.assignDocumentGroup(document.id, coast.id);
      const provider = await core.saveChatProvider({ kind: "ollama", modelId: "local-check" });
      await core.updateSettings({
        user: { chatModel: { providerId: provider.id, modelId: "local-check" } },
      });
      const claude = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [coast.id],
        propose: true,
      });

      const mind = await core.createMind({ title: "Already checked", folderId: coast.id });
      const client = await connectToMind(core, mind.id);
      writeMind(client, [note("The north quay holds 42 boats.")]);
      await client.settled();
      client.doc.destroy();

      await core.checkMind({ mindId: mind.id, requestId: "req-seed", mode: "all" });
      sent.length = 0;

      // 1. Conversation reading check results emits ai_request_ended and NO check_run.
      const done = new Promise<NoteTurnEvent>((resolve) => {
        const off = core.on("agents.noteTurn", (ev) => {
          if (ev.state !== "working") {
            off();
            resolve(ev);
          }
        });
      });
      await core.askInNote({
        mindId: mind.id,
        pairingId: claude.pairing.id,
        words: "Read the check results.",
      });
      expect((await done).state).toBe("landed");
      expect(fieldsOf(sent, "check_run")).toEqual([]);
      expect(fieldsOf(sent, "ai_request_ended")).toEqual([
        expect.objectContaining({ where: "note_conversation", outcome: "answered" }),
      ]);

      // 2. Outside agent reading check results emits NO check_run and tracks the request as normal.
      const seedOutside = await connectLegacyAgent(claude.launch);
      const agentNote = structured<{ mindId: string }>(
        await seedOutside.callTool({
          name: "create_mind",
          arguments: {
            title: "Already checked agent note",
            folderId: coast.id,
            markdown: "The north quay holds 42 boats.",
          },
        }),
      );
      await seedOutside.close();
      await new Promise((resolve) => setTimeout(resolve, 100));
      await core.checkMind({ mindId: agentNote.mindId, requestId: "req-seed-agent", mode: "all" });
      const beforeOutsideRead = sent.length;

      const outside = await connectLegacyAgent(claude.launch);
      structured(
        await outside.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: agentNote.mindId },
        }),
      );
      structured(await outside.callTool({ name: "search", arguments: { query: "north quay" } }));
      await outside.close();
      await new Promise((resolve) => setTimeout(resolve, 100));

      const afterOutsideRead = sent.slice(beforeOutsideRead);
      expect(fieldsOf(afterOutsideRead, "check_run")).toEqual([]);
      expect(
        fieldsOf(afterOutsideRead, "ai_request_ended").filter(
          (each) => each.where === "outside_agent",
        ),
      ).toEqual([
        expect.objectContaining({
          where: "outside_agent",
          program: "claude-code",
          outcome: "answered",
        }),
      ]);
    } finally {
      core.close();
    }
  });

  test("quitting mid-run drops held outside bursts, active checks and open turns without sending", async () => {
    const clock = manualClock("2026-11-04T10:00:00.000Z");
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const socketPath = agentSocketPath(dataDir, process.platform);
    const { sender, sent } = fakeSender();
    let startedRuns = 0;
    let bothStarted: (() => void) | null = null;
    const ready = new Promise<void>((resolve) => {
      bothStarted = resolve;
    });
    const ownAi: OwnAiRunner = {
      installed: async (client) => client === "claude-code",
      status: async () => ({ kind: "ready", version: "2.0.0" }),
      choosesModes: () => true,
      purge: async () => true,
      run: async (request) => {
        request.started?.();
        startedRuns += 1;
        if (startedRuns === 2) bothStarted?.();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) resolve();
          else request.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        return { kind: "finished", reply: "" };
      },
    };
    const core = startCore(dataDir, {
      now: clock.now,
      keychain: createMemoryKeychain(),
      usageData: sender,
      agents: await agentsAdapter(dataDir),
      ownAi,
      canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
    });
    let outside: Awaited<ReturnType<typeof connectLegacyAgent>> | null = null;
    try {
      await core.updatePrivacySettings({ usageData: true });
      await core.setAgentsEnabled(true);
      await agentSocketAnswers(socketPath);
      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const added = await addAndProcess(core, [
        await writeSourceFile(sources, "Harbour survey.md", SURVEY),
      ]);
      for (const document of added) await core.assignDocumentGroup(document.id, coast.id);
      const claude = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [coast.id],
        propose: true,
      });

      const makeNote = async (title: string) => {
        const mind = await core.createMind({ title, folderId: coast.id });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note("The north quay holds 42 boats.")]);
        await client.settled();
        client.doc.destroy();
        return mind;
      };
      const btnMind = await makeNote("Quit button");
      const convMind = await makeNote("Quit conv");

      expect((await core.checkWithOwnAi(btnMind.id, claude.pairing.id)).kind).toBe("started");
      expect(
        (
          await core.askInNote({
            mindId: convMind.id,
            pairingId: claude.pairing.id,
            words: "Wait forever.",
          })
        ).kind,
      ).toBe("started");
      await ready;

      outside = await connectLegacyAgent(claude.launch);
      const outsideCreated = structured<{ mindId: string }>(
        await outside.callTool({
          name: "create_mind",
          arguments: {
            title: "Quit outside burst",
            folderId: coast.id,
            markdown: "The north quay holds 42 boats.",
          },
        }),
      );
      structured(
        await outside.callTool({
          name: "check_mind_yourself",
          arguments: { mindId: outsideCreated.mindId },
        }),
      );

      const beforeClose = sent.length;
      core.close();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(sent.slice(beforeClose)).toEqual([]);
    } finally {
      await outside?.close().catch(() => undefined);
      core.close();
    }
  });

  test.each([true])(
    "conversation broke path keeps startedAt, wrote_note and carried_citations (conversation files %s)",
    async (conversationFiles) => {
      const clock = manualClock("2026-11-05T10:00:00.000Z");
      const dataDir = await createTempDataFolder();
      const sources = await createSourceFolder();
      const socketPath = agentSocketPath(dataDir, process.platform);
      const { sender, sent } = fakeSender();
      let runCalls = 0;
      const ownAi: OwnAiRunner = {
        installed: async (client) => client === "claude-code",
        status: async () => ({ kind: "ready", version: "2.0.0" }),
        choosesModes: () => true,
        purge: async () => true,
        run: (request) => {
          runCalls += 1;
          return (async () => {
            request.started?.();
            const agent = await connectLegacyAgent(request.server);
            try {
              const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
              const read = structured<{ version: string }>(
                await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
              );
              const text = conversationFiles
                ? "The north quay holds 42 boats."
                : `The north quay holds 42 boats. ${await citeQuote(agent, "north quay", "The north quay holds 42 boats")}`;
              structured(
                await agent.callTool({
                  name: "propose_changes",
                  arguments: {
                    mindId,
                    version: read.version,
                    changes: [{ paragraph: "¶1+", text }],
                  },
                }),
              );
              clock.advance(12_000);
              return { kind: "failed", reason: "lost-conversation" } as const;
            } finally {
              await agent.close();
            }
          })();
        },
      };
      const filesAdapters = await ownAiWithFiles(ownAi, conversationFiles);
      const core = startCore(dataDir, {
        now: clock.now,
        keychain: createMemoryKeychain(),
        usageData: sender,
        agents: await agentsAdapter(dataDir),
        ...filesAdapters,
        ownAi: {
          ...filesAdapters.ownAi,
          run: (request) => {
            if (runCalls >= 1) throw new Error("unexpected synchronous crash");
            return filesAdapters.ownAi.run(request);
          },
        },
        canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
      });
      try {
        await core.updatePrivacySettings({ usageData: true });
        await core.setAgentsEnabled(true);
        await agentSocketAnswers(socketPath);
        const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
        const added = await addAndProcess(core, [
          await writeSourceFile(sources, "Harbour survey.md", SURVEY),
        ]);
        for (const document of added) await core.assignDocumentGroup(document.id, coast.id);
        const claude = await core.connectAgent({
          name: "Claude Code",
          client: "claude-code",
          folderIds: [coast.id],
          propose: true,
        });
        const mind = await core.createMind({ title: "Broke memo", folderId: coast.id });
        const client = await connectToMind(core, mind.id);
        writeMind(client, [note("Initial line.")]);
        await client.settled();
        client.doc.destroy();

        const done = new Promise<NoteTurnEvent>((resolve) => {
          const off = core.on("agents.noteTurn", (ev) => {
            if (ev.state !== "working") {
              off();
              resolve(ev);
            }
          });
        });
        await core.askInNote({
          mindId: mind.id,
          pairingId: claude.pairing.id,
          words: "Add the north quay boat count.",
        });
        expect(await done).toMatchObject({ state: "failed", problem: "failed" });
        expect(fieldsOf(sent, "ai_request_ended")).toEqual([
          expect.objectContaining({
            where: "note_conversation",
            program: "claude-code",
            outcome: "failed",
            duration: "5_15",
            wrote_note: true,
            made_note: false,
            carried_citations: !conversationFiles,
          }),
        ]);
      } finally {
        core.close();
      }
    },
  );

  test("outside-agent idle timeout groups calls within two minutes and flushes after two minutes", () => {
    expect(DEFAULT_OUTSIDE_IDLE_MS).toBe(120_000);
    vi.useFakeTimers();
    try {
      let now = 1_000_000;
      const recorded: unknown[] = [];
      const tracker = createOutsideAiUsageTracker({
        enabled: () => true,
        now: () => now,
        record: (event) => recorded.push(event),
      });
      tracker.onCall({
        pairingId: "p1",
        client: "claude-code",
        tool: "search",
        outcome: "done",
        durationMs: 100,
        documentIds: [],
        mindId: null,
      });
      now += 60_000;
      vi.advanceTimersByTime(60_000);
      expect(recorded).toEqual([]);

      tracker.onCall({
        pairingId: "p1",
        client: "claude-code",
        tool: "search",
        outcome: "done",
        durationMs: 100,
        documentIds: [],
        mindId: null,
      });
      now += 119_000;
      vi.advanceTimersByTime(119_000);
      expect(recorded).toEqual([]);

      now += 1_000;
      vi.advanceTimersByTime(1_000);
      expect(recorded).toEqual([
        {
          event: "ai_request_ended",
          fields: {
            where: "outside_agent",
            program: "claude-code",
            outcome: "answered",
            duration: "60_300",
            wrote_note: false,
            made_note: false,
            carried_citations: false,
          },
        },
      ]);
      tracker.clear();
    } finally {
      vi.useRealTimers();
    }
  });

  test("check_run skips nothing-to-check across button, conversation, and outside agent, while keeping failed starts", async () => {
    const clock = manualClock("2026-11-06T10:00:00.000Z");
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const socketPath = agentSocketPath(dataDir, process.platform);
    const { sender, sent } = fakeSender();
    let runnerMode: "check-nothing" | "fail-start" = "check-nothing";
    const ownAi: OwnAiRunner = {
      installed: async (client) => client === "claude-code",
      status: async () => ({ kind: "ready", version: "2.0.0" }),
      choosesModes: () => true,
      purge: async () => true,
      run: async (request) => {
        request.started?.();
        if (runnerMode === "fail-start") {
          clock.advance(2_000);
          return { kind: "failed", reason: "service" };
        }
        const agent = await connectLegacyAgent(request.server);
        try {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          structured(await agent.callTool({ name: "check_mind", arguments: { mindId } }));
          clock.advance(1_000);
          return { kind: "finished", reply: "Already checked." };
        } finally {
          await agent.close();
        }
      },
    };
    const core = startCore(dataDir, {
      now: clock.now,
      keychain: createMemoryKeychain(),
      usageData: sender,
      agents: await agentsAdapter(dataDir),
      ownAi,
      canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
      createChatModel: () => checkingModel(PLANS),
    });
    try {
      await core.updatePrivacySettings({ usageData: true });
      await core.setAgentsEnabled(true);
      await agentSocketAnswers(socketPath);
      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const added = await addAndProcess(core, [
        await writeSourceFile(sources, "Harbour survey.md", SURVEY),
      ]);
      for (const document of added) await core.assignDocumentGroup(document.id, coast.id);
      const provider = await core.saveChatProvider({ kind: "ollama", modelId: "local-check" });
      await core.updateSettings({
        user: { chatModel: { providerId: provider.id, modelId: "local-check" } },
      });
      const claude = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [coast.id],
        propose: true,
      });

      // 1. Outside agent calling check_mind twice on a one-sentence Note: only the first emits check_run.
      const outside = await connectLegacyAgent(claude.launch);
      const outsideNote = structured<{ mindId: string }>(
        await outside.callTool({
          name: "create_mind",
          arguments: {
            title: "Twice checked outside",
            folderId: coast.id,
            markdown: "The north quay holds 42 boats.",
          },
        }),
      );
      structured(
        await outside.callTool({ name: "check_mind", arguments: { mindId: outsideNote.mindId } }),
      );
      expect(fieldsOf(sent, "check_run")).toEqual([
        expect.objectContaining({
          started_by: "outside_agent",
          program: "in-app",
          sentences: "1_5",
          outcome: "done",
        }),
      ]);
      structured(
        await outside.callTool({ name: "check_mind", arguments: { mindId: outsideNote.mindId } }),
      );
      expect(fieldsOf(sent, "check_run")).toHaveLength(1);
      await outside.close();

      // 2. Button checkMind called twice (mode: "changed"): second call ("nothing") emits no check_run.
      const btnNote = await core.createMind({ title: "Twice checked button", folderId: coast.id });
      const btnClient = await connectToMind(core, btnNote.id);
      writeMind(btnClient, [note("The north quay holds 42 boats.")]);
      await btnClient.settled();
      btnClient.doc.destroy();

      await core.checkMind({ mindId: btnNote.id, requestId: "req-btn-1", mode: "changed" });
      expect(fieldsOf(sent, "check_run")).toHaveLength(2);
      const nothingResult = await core.checkMind({
        mindId: btnNote.id,
        requestId: "req-btn-2",
        mode: "changed",
      });
      expect(nothingResult).toEqual({ kind: "nothing" });
      expect(fieldsOf(sent, "check_run")).toHaveLength(2);

      // 3. Note conversation calling check_mind on an already-checked Note emits no check_run.
      runnerMode = "check-nothing";
      const turnDone = new Promise<NoteTurnEvent>((resolve) => {
        const off = core.on("agents.noteTurn", (ev) => {
          if (ev.state !== "working") {
            off();
            resolve(ev);
          }
        });
      });
      const convStart = await core.askInNote({
        mindId: outsideNote.mindId,
        pairingId: claude.pairing.id,
        words: "Check again.",
      });
      expect(convStart.kind).toBe("started");
      expect((await turnDone).state).toBe("landed");
      expect(fieldsOf(sent, "check_run")).toHaveLength(2);

      // 4. Started check failing before any sentence reaches the model still emits check_run (outcome: "failed", sentences: "0").
      runnerMode = "fail-start";
      const freshNote = await core.createMind({ title: "Fail start note", folderId: coast.id });
      const freshClient = await connectToMind(core, freshNote.id);
      writeMind(freshClient, [note("The north quay holds 42 boats.")]);
      await freshClient.settled();
      freshClient.doc.destroy();

      const failedDone = nextEvent(core, "agents.ownCheck");
      expect((await core.checkWithOwnAi(freshNote.id, claude.pairing.id)).kind).toBe("started");
      expect((await failedDone).outcome).toBe("failed");
      expect(fieldsOf(sent, "check_run")).toHaveLength(3);
      expect(fieldsOf(sent, "check_run")[2]).toEqual(
        expect.objectContaining({
          started_by: "button",
          program: "claude-code",
          sentences: "0",
          outcome: "failed",
          supported: "0",
          contradicted: "0",
          unsupported: "0",
          not_found: "0",
          not_checked: "0",
        }),
      );
    } finally {
      core.close();
    }
  });

  test("check_fix_applied records way: asked_ai only when a fix ask lands in the Note or handed file", async () => {
    const clock = manualClock("2026-11-07T10:00:00.000Z");
    const dataDir = await createTempDataFolder();
    const sources = await createSourceFolder();
    const files = await createSourceFolder();
    const socketPath = agentSocketPath(dataDir, process.platform);
    const { sender, sent } = fakeSender();
    let convAction: "propose" | "refuse" = "propose";
    let proposedText = "The south quay holds 19 boats.";

    const ownAi: OwnAiRunner = {
      installed: async (client) => client === "claude-code",
      status: async () => ({ kind: "ready", version: "2.0.0" }),
      choosesModes: () => true,
      purge: async () => true,
      run: async (request) => {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          const mindId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
          const read = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          const result = await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              version: convAction === "refuse" ? "stale-version" : read.version,
              changes: [{ paragraph: "¶1", text: proposedText }],
            },
          });
          if (convAction === "refuse") {
            expect((result as { isError?: boolean }).isError).toBe(true);
          } else {
            structured(result);
          }
          clock.advance(2_000);
          return { kind: "finished", reply: "Done." };
        } finally {
          await agent.close();
        }
      },
    };

    const core = startCore(dataDir, {
      now: clock.now,
      keychain: createMemoryKeychain(),
      usageData: sender,
      agents: await agentsAdapter(dataDir),
      ownAi,
      canvasFiles: createCanvasFiles(join(dataDir, "Canvases")),
    });
    try {
      await core.updatePrivacySettings({ usageData: true });
      await core.setAgentsEnabled(true);
      await agentSocketAnswers(socketPath);
      const coast = await core.createLibraryGroup({ name: "Coast", description: "The sea." });
      const added = await addAndProcess(core, [
        await writeSourceFile(sources, "Harbour survey.md", SURVEY),
      ]);
      for (const document of added) await core.assignDocumentGroup(document.id, coast.id);
      const claude = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [coast.id],
        propose: true,
      });

      const waitTurnEnd = () =>
        new Promise<NoteTurnEvent>((resolve) => {
          const off = core.on("agents.noteTurn", (ev) => {
            if (ev.state !== "working") {
              off();
              resolve(ev);
            }
          });
        });

      // 1. Note-conversation fix ask landing immediately on an AI-written Note -> 1 asked_ai.
      const seedAgent = await connectLegacyAgent(claude.launch);
      const aiNote = structured<{ mindId: string }>(
        await seedAgent.callTool({
          name: "create_mind",
          arguments: {
            title: "AI drafted memo",
            folderId: coast.id,
            markdown: "The south quay holds 17 boats.",
          },
        }),
      );
      await seedAgent.close();

      convAction = "propose";
      proposedText = "The south quay holds 19 boats.";
      let turnDone = waitTurnEnd();
      expect(
        (
          await core.askInNote({
            mindId: aiNote.mindId,
            pairingId: claude.pairing.id,
            words: "Fix the boat count.",
            fixAsk: true,
          })
        ).kind,
      ).toBe("started");
      expect((await turnDone).state).toBe("landed");
      expect(fieldsOf(sent, "check_fix_applied")).toEqual([
        expect.objectContaining({ way: "asked_ai" }),
      ]);

      // 2. Non-fix Note-conversation ask landing on the AI-written Note -> 0 additional events.
      proposedText = "The south quay holds 19 boats in summer.";
      turnDone = waitTurnEnd();
      await core.askInNote({
        mindId: aiNote.mindId,
        pairingId: claude.pairing.id,
        words: "Mention summer.",
      });
      expect((await turnDone).state).toBe("landed");
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(1);

      // 3. Refused propose_changes on a fixAsk turn -> 0 additional events.
      convAction = "refuse";
      turnDone = waitTurnEnd();
      await core.askInNote({
        mindId: aiNote.mindId,
        pairingId: claude.pairing.id,
        words: "Fix again.",
        fixAsk: true,
      });
      expect((await turnDone).state).toBe("landed");
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(1);

      // 4. Waiting proposal on User-written Note: 0 while waiting, +1 when accepted, +0 on later edits, +0 when declined.
      const userNote = await core.createMind({ title: "User memo", folderId: coast.id });
      const userClient = await connectToMind(core, userNote.id);
      writeMind(userClient, [note("The south quay holds 17 boats.")]);
      await userClient.settled();

      convAction = "propose";
      proposedText = "The south quay holds 19 boats.";
      turnDone = waitTurnEnd();
      await core.askInNote({
        mindId: userNote.id,
        pairingId: claude.pairing.id,
        words: "Fix the south quay count.",
        fixAsk: true,
      });
      expect((await turnDone).state).toBe("landed");
      // Still waiting for the User to accept: must not count yet.
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(1);

      // Accept the waiting proposal through Yjs -> core.applyMindUpdate records asked_ai once.
      const resolvedAccept = decideProposals(
        userClient.doc.getXmlFragment(MIND_CONTENT_FIELD),
        () => true,
        "accept",
      );
      expect(resolvedAccept.length).toBeGreaterThan(0);
      await userClient.settled();
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(2);
      expect(fieldsOf(sent, "check_fix_applied")[1]).toEqual(
        expect.objectContaining({ way: "asked_ai" }),
      );

      // Subsequent ordinary edit to the same Note must NOT double-count the already accepted fix.
      writeMind(userClient, [note("The south quay holds 19 boats year-round.")]);
      await userClient.settled();
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(2);

      // Another fix ask on the User-written Note, declined by the User -> 0 additional events.
      proposedText = "The south quay holds 20 boats.";
      turnDone = waitTurnEnd();
      await core.askInNote({
        mindId: userNote.id,
        pairingId: claude.pairing.id,
        words: "Change to 20.",
        fixAsk: true,
      });
      expect((await turnDone).state).toBe("landed");
      const resolvedReject = decideProposals(
        userClient.doc.getXmlFragment(MIND_CONTENT_FIELD),
        () => true,
        "reject",
      );
      expect(resolvedReject.length).toBeGreaterThan(0);
      await userClient.settled();
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(2);

      // 5. Link-route outside-agent fix ask: landed -> +1, refused -> +0, non-fix -> +0.
      await core.askAgent({
        pairingId: claude.pairing.id,
        mindId: aiNote.mindId,
        ask: {
          kind: "fix",
          sentences: [{ sentence: "The south quay holds 17 boats.", verdict: "contradicted" }],
        },
      });
      const outside = await connectLegacyAgent(claude.launch);
      structured(await outside.callTool({ name: "read_request", arguments: {} }));
      const readAi = structured<{ version: string }>(
        await outside.callTool({
          name: "read_mind",
          arguments: { mindId: aiNote.mindId, named: true },
        }),
      );
      // Refused write first -> +0.
      const badWrite = await outside.callTool({
        name: "propose_changes",
        arguments: {
          mindId: aiNote.mindId,
          version: "wrong-version",
          changes: [{ paragraph: "¶1", text: "Bad version." }],
        },
      });
      expect((badWrite as { isError?: boolean }).isError).toBe(true);
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(2);
      // Landed write for the same fix ask -> +1.
      structured(
        await outside.callTool({
          name: "propose_changes",
          arguments: {
            mindId: aiNote.mindId,
            version: readAi.version,
            changes: [{ paragraph: "¶1", text: "The south quay holds 19 boats per survey." }],
          },
        }),
      );
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(3);

      // Non-fix link ask clears active fix state -> landed write adds +0.
      await core.askAgent({
        pairingId: claude.pairing.id,
        mindId: aiNote.mindId,
        ask: { kind: "note" },
      });
      structured(await outside.callTool({ name: "read_request", arguments: {} }));
      const readAi2 = structured<{ version: string }>(
        await outside.callTool({
          name: "read_mind",
          arguments: { mindId: aiNote.mindId, named: true },
        }),
      );
      structured(
        await outside.callTool({
          name: "propose_changes",
          arguments: {
            mindId: aiNote.mindId,
            version: readAi2.version,
            changes: [{ paragraph: "¶1", text: "The south quay holds 19 boats today." }],
          },
        }),
      );
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(3);

      // 6. Handed-over file fix ask: fresh updated file -> +1; identical-bytes poll -> +0.
      const deckFile = join(files, "Fixable deck.pptx");
      await writeFile(deckFile, DECK);
      const handed = structured<{ mindId: string }>(
        await outside.callTool({
          name: "hand_over_file",
          arguments: { path: deckFile, folderId: coast.id },
        }),
      );
      await core.askAgent({
        pairingId: claude.pairing.id,
        mindId: handed.mindId,
        ask: {
          kind: "fix",
          sentences: [{ sentence: "The south quay holds 17 boats.", verdict: "contradicted" }],
        },
      });
      structured(await outside.callTool({ name: "read_request", arguments: {} }));
      await writeFile(
        deckFile,
        plainDeck([{ title: "Updated deck" }, { lines: ["The south quay holds 19 boats."] }]),
      );
      structured(
        await outside.callTool({
          name: "hand_over_file",
          arguments: { path: deckFile, folderId: coast.id },
        }),
      );
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(4);
      // Identical-bytes poll is not a fresh landing -> still 4.
      structured(
        await outside.callTool({
          name: "hand_over_file",
          arguments: { path: deckFile, folderId: coast.id },
        }),
      );
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(4);
      await outside.close();

      // 7. Privacy guard: a fix accepted while usage data is off never retroactively counts when turned back on.
      await core.updatePrivacySettings({ usageData: false });
      proposedText = "The south quay holds 19 boats quietly.";
      turnDone = waitTurnEnd();
      await core.askInNote({
        mindId: userNote.id,
        pairingId: claude.pairing.id,
        words: "Fix while off.",
        fixAsk: true,
      });
      expect((await turnDone).state).toBe("landed");
      decideProposals(userClient.doc.getXmlFragment(MIND_CONTENT_FIELD), () => true, "accept");
      await userClient.settled();
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(4);

      await core.updatePrivacySettings({ usageData: true });
      writeMind(userClient, [note("Post-reenable edit.")]);
      await userClient.settled();
      expect(fieldsOf(sent, "check_fix_applied")).toHaveLength(4);

      userClient.doc.destroy();
    } finally {
      core.close();
    }
  });
});
