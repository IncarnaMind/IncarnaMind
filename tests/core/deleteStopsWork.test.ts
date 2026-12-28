import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DATABASE_FILE, MIND_SETTINGS_FIELD } from "../../src/core";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { openDatabase } from "../../src/core/storage";
import { writeVerification } from "../../src/shared/verification";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";
import { called, reportPage, supportedFrom } from "../helpers/ownRunShared";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function setupWithRunner(runner: OwnAiRunner) {
  await buildAgentShim();
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: runner },
    { modelSetUp: false },
  );
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  const { pairing } = await core.connectAgent({
    name: "Claude Code",
    client: "claude-code",
    folderIds: [folder.id],
    propose: true,
  });
  return { core, folder, pairing };
}

async function writeNote(
  core: Awaited<ReturnType<typeof startAgentsCore>>["core"],
  folderId: string,
  title: string,
  text: string,
) {
  const mind = await core.createMind({ title, folderId });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note(text)]);
  await client.settled();
  await core.closeMind(mind.id);
  return mind;
}

describe("deleting a Note stops its conversation answers and blocks post-delete writes", () => {
  it("stops a running answer on deleteMind, marks queued turns unsent, blocks late create_mind, and restores partial reply as stopped", async () => {
    const midRun = deferred<void>();
    const afterDeleteChecked = deferred<void>();
    let aborted = false;
    let lateCreateSucceeded = false;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        request.progress?.({ kind: "said", text: "Partial harbour reply." });
        midRun.resolve();
        await new Promise<void>((resolve) => {
          if (request.signal.aborted) {
            aborted = true;
            resolve();
            return;
          }
          request.signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              resolve();
            },
            { once: true },
          );
        });
        try {
          const created = await agent.callTool({
            name: "create_mind",
            arguments: { title: "Ghost Note", markdown: "Must not land after deletion." },
          });
          if (!(created as { isError?: boolean }).isError) lateCreateSucceeded = true;
        } catch {
          // Expected: grant was revoked on abort.
        } finally {
          await agent.close().catch(() => undefined);
          afterDeleteChecked.resolve();
        }
        return { kind: "failed", reason: "other" };
      },
      purge: async () => true,
    };

    const { core, folder, pairing } = await setupWithRunner(runner);
    try {
      const mind = await writeNote(core, folder.id, "Tide log", "Tide stood at 4 metres.");
      const started = await core.askInNote({
        mindId: mind.id,
        words: "Summarise the tide log",
        pairingId: pairing.id,
      });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") return;
      await midRun.promise;

      const queued = await core.askInNote({
        mindId: mind.id,
        words: "Follow up on wind speed",
        conversationId: started.conversationId,
      });
      expect(queued.kind).toBe("sent");
      if (queued.kind !== "sent") return;

      await core.deleteMind(mind.id);
      expect(aborted).toBe(true);
      await afterDeleteChecked.promise;
      expect(lateCreateSucceeded).toBe(false);
      expect(await core.listMinds()).toEqual([]);

      await vi.waitFor(async () => expect(await core.noteRunningTurns()).toEqual([]));

      await core.restore([{ kind: "mind", id: mind.id }]);
      const turns = await core.noteTurnsForMind(mind.id);
      const first = turns.find((each) => each.id === started.turnId);
      const second = turns.find((each) => each.id === queued.turnId);
      expect(first?.outcome).toBe("stopped");
      expect(first?.reply).toContain("Partial harbour reply.");
      expect(second?.outcome).toBe("unsent");
    } finally {
      core.close();
    }
  }, 30_000);

  it("stops a starting (preflighting) conversation answer on deleteMind without launching the program", async () => {
    const statusStarted = deferred<void>();
    const statusGate = deferred<OwnAiStatus>();
    let runs = 0;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => {
        statusStarted.resolve();
        return statusGate.promise;
      },
      run: async () => {
        runs += 1;
        return { kind: "finished", reply: "Should not run." };
      },
      purge: async () => true,
    };

    const { core, folder, pairing } = await setupWithRunner(runner);
    try {
      const mind = await writeNote(core, folder.id, "Pier draft", "Pier length is 80 metres.");
      const asking = core.askInNote({
        mindId: mind.id,
        words: "Check the pier draft",
        pairingId: pairing.id,
      });
      await statusStarted.promise;

      await core.deleteMind(mind.id);
      statusGate.resolve({ kind: "ready" });
      const started = await asking;
      expect(started.kind).toBe("started");
      if (started.kind !== "started") return;
      expect(runs).toBe(0);
      expect(await core.noteRunningTurns()).toEqual([]);

      await core.restore([{ kind: "mind", id: mind.id }]);
      const turns = await core.noteTurnsForMind(mind.id);
      expect(turns.find((each) => each.id === started.turnId)?.outcome).toBe("stopped");
    } finally {
      core.close();
    }
  }, 30_000);

  it("in a multi-Note conversation, deleting one Note stops only turns asked in that Note", async () => {
    const turnBStarted = deferred<void>();
    const releaseTurnB = deferred<void>();
    let turnBAborted = false;
    const turnAStarted = deferred<void>();
    let turnAAborted = false;
    const turnBFollowUpLanded = deferred<void>();
    const unexpectedPrompts: string[] = [];

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        request.started?.();
        if (request.prompt.includes("Start thread")) {
          return { kind: "finished", reply: "Seeded conversation." };
        }
        if (request.prompt.includes("Answer about Note B")) {
          turnBStarted.resolve();
          request.signal.addEventListener("abort", () => {
            turnBAborted = true;
          });
          await releaseTurnB.promise;
          return { kind: "finished", reply: "Note B answer landed." };
        }
        if (request.prompt.includes("Answer about Note A")) {
          turnAStarted.resolve();
          request.progress?.({ kind: "said", text: "Partial Note A reply." });
          await new Promise<void>((resolve) => {
            request.signal.addEventListener("abort", () => {
              turnAAborted = true;
              resolve();
            });
          });
          return { kind: "failed", reason: "other" };
        }
        if (
          noteBId !== "" &&
          request.prompt.includes(noteBId) &&
          !request.prompt.includes("Answer about Note B")
        ) {
          const agent = await connectLegacyAgent(request.server);
          try {
            const { given } = await called(agent, "check_mind_yourself", { mindId: noteBId });
            await reportPage(agent, noteBId, given, supportedFrom(given));
          } finally {
            await agent.close().catch(() => undefined);
          }
          turnBFollowUpLanded.resolve();
          return { kind: "finished", reply: "Note B follow-up landed." };
        }
        unexpectedPrompts.push(request.prompt);
        return { kind: "finished", reply: "Unexpected." };
      },
      purge: async () => true,
    };

    let noteBId = "";
    const { core, folder, pairing } = await setupWithRunner(runner);
    try {
      const dir = await createSourceFolder();
      const src = await writeSourceFile(dir, "beta-source.txt", "Official source: Beta facts.");
      const { documents } = await core.addDocuments([src], { groupId: folder.id });
      await waitForProcessing(
        core,
        documents.map((doc) => doc.id),
      );
      const noteA = await writeNote(core, folder.id, "Note A", "Alpha facts.");
      const noteB = await writeNote(core, folder.id, "Note B", "Beta facts.");
      noteBId = noteB.id;

      const seed = await core.askInNote({
        mindId: noteA.id,
        words: "Start thread",
        pairingId: pairing.id,
      });
      expect(seed.kind).toBe("started");
      if (seed.kind !== "started") return;
      const conversationId = seed.conversationId;
      await vi.waitFor(async () => expect(await core.noteRunningTurns()).toEqual([]));

      // Part 1: Note B is running, Note A is queued behind it; deleting Note A leaves Note B running.
      const runB = await core.askInNote({
        mindId: noteB.id,
        words: "Answer about Note B",
        conversationId,
      });
      expect(runB.kind).toBe("started");
      await turnBStarted.promise;

      const queuedA = await core.askInNote({
        mindId: noteA.id,
        words: "Queued on Note A",
        conversationId,
        intoRunning: true,
        purpose: { kind: "check" },
      });
      expect(queuedA.kind).toBe("sent");
      if (queuedA.kind !== "sent") return;

      await core.deleteMind(noteA.id);
      expect(turnBAborted).toBe(false);
      releaseTurnB.resolve();
      await vi.waitFor(async () => expect(await core.noteRunningTurns()).toEqual([]));
      expect(unexpectedPrompts).toEqual([]);

      await core.restore([{ kind: "mind", id: noteA.id }]);
      expect(
        (await core.noteTurnsForMind(noteA.id)).find((each) => each.id === queuedA.turnId)?.outcome,
      ).toBe("unsent");
      if (runB.kind === "started") {
        expect(
          (await core.noteTurnsForMind(noteB.id)).find((each) => each.id === runB.turnId)?.outcome,
        ).toBe("landed");
      }

      // Part 2: Note A is running, Note B is queued behind it; deleting Note A stops Note A and still runs Note B.
      const runA = await core.askInNote({
        mindId: noteA.id,
        words: "Answer about Note A",
        conversationId,
      });
      expect(runA.kind).toBe("started");
      await turnAStarted.promise;

      const queuedB = await core.askInNote({
        mindId: noteB.id,
        words: "Follow up on Note B",
        conversationId,
        intoRunning: true,
        purpose: { kind: "check" },
      });
      expect(queuedB.kind).toBe("sent");
      if (queuedB.kind !== "sent") return;

      await core.deleteMind(noteA.id);
      expect(turnAAborted).toBe(true);
      await turnBFollowUpLanded.promise;
      await vi.waitFor(async () => expect(await core.noteRunningTurns()).toEqual([]));
      expect(unexpectedPrompts).toEqual([]);

      expect(
        (await core.noteTurnsForMind(noteB.id)).find((each) => each.id === queuedB.turnId)?.outcome,
      ).toBe("landed");
      await core.restore([{ kind: "mind", id: noteA.id }]);
      if (runA.kind === "started") {
        const stoppedA = (await core.noteTurnsForMind(noteA.id)).find(
          (each) => each.id === runA.turnId,
        );
        expect(stoppedA?.outcome).toBe("stopped");
        expect(stoppedA?.reply).toContain("Partial Note A reply.");
      }
    } finally {
      core.close();
    }
  }, 30_000);

  it("ordinary Stop keeps already-accepted edits and streamed reply intact", async () => {
    const edited = deferred<void>();
    let editAccepted = false;
    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        request.started?.();
        const agent = await connectLegacyAgent(request.server);
        try {
          const read = await called(agent, "read_mind", { mindId: mindIdRef, named: true });
          const version = (read.given as { version?: string }).version ?? "";
          const res = (await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId: mindIdRef,
              version,
              changes: [
                {
                  paragraph: "¶1",
                  text: "Updated pier fact before Stop.",
                },
              ],
            },
          })) as { isError?: boolean };
          editAccepted = res.isError !== true;
          request.progress?.({ kind: "said", text: "Already streamed before Stop." });
          edited.resolve();
          await new Promise<void>((resolve) => {
            request.signal.addEventListener("abort", () => resolve(), { once: true });
          });
        } finally {
          await agent.close().catch(() => undefined);
        }
        return { kind: "failed", reason: "other" };
      },
      purge: async () => true,
    };

    let mindIdRef = "";
    const { core, folder, pairing } = await setupWithRunner(runner);
    try {
      const mind = await writeNote(core, folder.id, "Stop test", "Original pier fact.");
      mindIdRef = mind.id;
      const started = await core.askInNote({
        mindId: mind.id,
        words: "Update the pier fact",
        pairingId: pairing.id,
      });
      expect(started.kind).toBe("started");
      if (started.kind !== "started") return;
      await edited.promise;
      expect(editAccepted).toBe(true);

      await core.stopInNote(started.conversationId);
      await vi.waitFor(async () => expect(await core.noteRunningTurns()).toEqual([]));

      const turns = await core.noteTurnsForMind(mind.id);
      const stopped = turns.find((each) => each.id === started.turnId);
      expect(stopped?.outcome).toBe("stopped");
      expect(stopped?.reply).toContain("Already streamed before Stop.");

      const client = await connectToMind(core, mind.id);
      try {
        expect(readMind(client).textContent).toContain("Updated pier fact before Stop.");
      } finally {
        await core.closeMind(mind.id);
      }
    } finally {
      core.close();
    }
  }, 30_000);
});

describe("deleting Documents stops running file checks while preserving Undo results", () => {
  it("deleteDocument stops a running file check and Undo restores earlier results without running check", async () => {
    let runCount = 0;
    const secondStarted = deferred<void>();
    let secondAborted = false;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        runCount += 1;
        request.started?.();
        if (runCount === 1) {
          const agent = await connectLegacyAgent(request.server);
          try {
            const targetId = request.prompt.match(/mindId: ([^)]+)\)/)?.[1] ?? "";
            const { given } = await called(agent, "check_mind_yourself", { mindId: targetId });
            await reportPage(agent, targetId, given, supportedFrom(given));
          } finally {
            await agent.close().catch(() => undefined);
          }
          return { kind: "finished", reply: "Checked." };
        }
        secondStarted.resolve();
        await new Promise<void>((resolve) => {
          request.signal.addEventListener(
            "abort",
            () => {
              secondAborted = true;
              resolve();
            },
            { once: true },
          );
        });
        return { kind: "failed", reason: "other" };
      },
      purge: async () => true,
    };

    const { core, folder } = await setupWithRunner(runner);
    try {
      const dir = await createSourceFolder();
      const sourcePath = await writeSourceFile(
        dir,
        "harbour-source.txt",
        "Official log: Station 114 logged 124 high tides in March.",
      );
      const draftPath = await writeSourceFile(
        dir,
        "harbour-report.txt",
        "Station 114 logged 124 high tides in March.",
      );
      const { documents } = await core.addDocuments([sourcePath, draftPath], {
        groupId: folder.id,
      });
      await waitForProcessing(
        core,
        documents.map((doc) => doc.id),
      );
      const draft = documents.find((doc) => doc.name.startsWith("harbour-report"));
      expect(draft).toBeDefined();
      if (!draft) return;

      // First check lands supported marks.
      const first = await core.checkItem({ item: { kind: "file", documentId: draft.id } });
      expect(first).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
      await vi.waitFor(
        async () => {
          const [state] = await core.checkStates([{ kind: "file", documentId: draft.id }]);
          expect(state?.kind).toBe("checked");
        },
        { timeout: 15_000 },
      );

      // Second check runs and is interrupted by deleteDocument.
      const second = await core.checkItem({
        item: { kind: "file", documentId: draft.id },
        again: true,
      });
      expect(second).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
      await secondStarted.promise;

      await core.deleteDocument(draft.id);
      expect(secondAborted).toBe(true);
      expect(await core.listRunningChecks()).toEqual({ builtIn: [], ownAi: [] });

      // Undo restores the Document with its earlier checked results and no check running.
      await core.restore([{ kind: "document", id: draft.id }]);
      const [restoredState] = await core.checkStates([{ kind: "file", documentId: draft.id }]);
      expect(restoredState?.kind).toBe("checked");
      expect(restoredState?.done).toBeGreaterThan(0);
      expect(await core.listRunningChecks()).toEqual({ builtIn: [], ownAi: [] });
    } finally {
      core.close();
    }
  }, 40_000);

  it("batch deleteDocuments and unlinking a Linked folder stop running file checks", async () => {
    const abortedSignals: boolean[] = [];
    const startedGates = [deferred<void>(), deferred<void>(), deferred<void>()];
    let idx = 0;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        const myIdx = idx++;
        abortedSignals[myIdx] = false;
        request.started?.();
        startedGates[myIdx]?.resolve();
        await new Promise<void>((resolve) => {
          request.signal.addEventListener(
            "abort",
            () => {
              abortedSignals[myIdx] = true;
              resolve();
            },
            { once: true },
          );
        });
        return { kind: "failed", reason: "other" };
      },
      purge: async () => true,
    };

    const { core, folder } = await setupWithRunner(runner);
    try {
      const dir = await createSourceFolder();
      const srcPath = await writeSourceFile(dir, "ref.txt", "Reference: Pier depth is 12 metres.");
      const aPath = await writeSourceFile(
        dir,
        "doc-a.txt",
        "Draft A says pier depth is 12 metres.",
      );
      const bPath = await writeSourceFile(
        dir,
        "doc-b.txt",
        "Draft B says pier depth is 12 metres.",
      );
      const { documents } = await core.addDocuments([srcPath, aPath, bPath], {
        groupId: folder.id,
      });
      await waitForProcessing(
        core,
        documents.map((doc) => doc.id),
      );
      const docA = documents.find((doc) => doc.name.startsWith("doc-a"));
      const docB = documents.find((doc) => doc.name.startsWith("doc-b"));
      expect(docA && docB).toBeTruthy();
      if (!docA || !docB) return;

      await core.checkItem({ item: { kind: "file", documentId: docA.id } });
      await core.checkItem({ item: { kind: "file", documentId: docB.id } });
      await Promise.all([startedGates[0]?.promise, startedGates[1]?.promise]);

      await core.deleteDocuments([docA.id, docB.id]);
      expect(abortedSignals[0]).toBe(true);
      expect(abortedSignals[1]).toBe(true);

      // Linked folder unlink stops a running file check on a Document from that Linked folder.
      const linkedDir = await createSourceFolder();
      await writeSourceFile(
        linkedDir,
        "linked-source.txt",
        "Official linked source: pier depth is 12 metres.",
      );
      await writeSourceFile(
        linkedDir,
        "linked-report.txt",
        "Linked draft says pier depth is 12 metres.",
      );
      const linked = await core.addLinkedFolder(linkedDir);
      let linkedDocId = "";
      await vi.waitFor(
        async () => {
          const all = await core.listDocuments();
          const ready = all.filter(
            (each) => each.linkedFolderId === linked.id && each.status === "ready",
          );
          const report = ready.find((each) => each.name.startsWith("linked-report"));
          expect(ready).toHaveLength(2);
          expect(report).toBeDefined();
          linkedDocId = report?.id ?? "";
        },
        { timeout: 15_000 },
      );
      const [pairing] = (await core.getAgents()).pairings;
      if (pairing) {
        const boundFolderId = linked.bound?.folder.id ?? linked.folderId;
        await core.updateAgent(pairing.id, {
          folderIds: boundFolderId ? [folder.id, boundFolderId] : [folder.id],
        });
      }

      const startedLinked = await core.checkItem({
        item: { kind: "file", documentId: linkedDocId },
        allDocuments: true,
      });
      expect(startedLinked).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
      await startedGates[2]?.promise;

      await core.removeLinkedFolder(linked.id);
      expect(abortedSignals[2]).toBe(true);
      expect(await core.listRunningChecks()).toEqual({ builtIn: [], ownAi: [] });
    } finally {
      core.close();
    }
  }, 40_000);

  it("renaming or moving a Document does not stop its running file check", async () => {
    const started = deferred<void>();
    const release = deferred<void>();
    let aborted = false;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        request.started?.();
        started.resolve();
        request.signal.addEventListener("abort", () => {
          aborted = true;
        });
        await release.promise;
        return { kind: "finished", reply: "Done." };
      },
      purge: async () => true,
    };

    const { core, folder } = await setupWithRunner(runner);
    try {
      const otherFolder = await core.createLibraryGroup({ name: "North Quay", description: "" });
      const [pairing] = (await core.getAgents()).pairings;
      if (pairing) await core.updateAgent(pairing.id, { folderIds: [folder.id, otherFolder.id] });

      const dir = await createSourceFolder();
      const srcPath = await writeSourceFile(dir, "source.txt", "Log: Berth 4 holds two ferries.");
      const docPath = await writeSourceFile(dir, "berth.txt", "Berth 4 holds two ferries.");
      const { documents } = await core.addDocuments([srcPath, docPath], { groupId: folder.id });
      await waitForProcessing(
        core,
        documents.map((doc) => doc.id),
      );
      const doc = documents.find((each) => each.name.startsWith("berth"));
      expect(doc).toBeDefined();
      if (!doc) return;

      const check = await core.checkItem({ item: { kind: "file", documentId: doc.id } });
      expect(check).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
      await started.promise;

      await core.renameDocument(doc.id, "Berth 4 renamed.txt");
      await core.assignDocumentGroup(doc.id, otherFolder.id);
      expect(aborted).toBe(false);
      expect((await core.listRunningChecks()).ownAi).toHaveLength(1);

      release.resolve();
      await vi.waitFor(async () =>
        expect(await core.listRunningChecks()).toEqual({ builtIn: [], ownAi: [] }),
      );
    } finally {
      core.close();
    }
  }, 30_000);
  it("marks a Send-now follow-up unsent on deleteMind so a fast Undo does not restart it", async () => {
    const midRun = deferred<void>();
    const releaseRun = deferred<void>();
    let runs = 0;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      run: async (request) => {
        runs += 1;
        request.started?.();
        request.progress?.({ kind: "said", text: "First partial reply." });
        if (runs === 1) {
          midRun.resolve();
          await releaseRun.promise;
        }
        return { kind: "finished", reply: "Done." };
      },
    };

    const { core, folder, pairing } = await setupWithRunner(runner);
    try {
      const mind = await writeNote(core, folder.id, "SendNow Undo", "Tide height.");
      const ended = deferred<void>();
      core.on("agents.noteTurn", (event) => {
        if (event.state === "stopped" || event.state === "landed" || event.state === "failed") {
          ended.resolve();
        }
      });

      const first = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "First request",
      });
      expect(first.kind).toBe("started");
      if (first.kind !== "started") return;
      await midRun.promise;

      const queued = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        conversationId: first.conversationId,
        words: "Follow-up promoted with Send now",
      });
      expect(queued.kind).toBe("sent");
      if (queued.kind !== "sent") return;
      await core.sendNowInNote(first.conversationId, queued.turnId);

      // Delete the Note, then restore it before the stopped run settles.
      await core.deleteMind(mind.id);
      await core.restore([{ kind: "mind", id: mind.id }]);
      releaseRun.resolve();
      await ended.promise;

      await vi.waitFor(async () => {
        const turns = await core.noteConversation(first.conversationId);
        expect(turns.find((t) => t.id === first.turnId)?.outcome).toBe("stopped");
        expect(turns.find((t) => t.id === queued.turnId)?.outcome).toBe("unsent");
      });
      expect(runs).toBe(1);
    } finally {
      core.close();
    }
  });
});

describe("conversation note check omits stopped runs from running()", () => {
  it("excludes a stopped conversation check from listRunningChecks() before the runner finishes", async () => {
    const checkStarted = deferred<void>();
    const releaseCheck = deferred<void>();
    let runs = 0;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      run: async (request) => {
        runs += 1;
        request.started?.();
        if (runs === 1) return { kind: "finished", reply: "Started conversation." };
        checkStarted.resolve();
        await releaseCheck.promise;
        return { kind: "finished", reply: "Check finished late." };
      },
    };

    const { core, folder, pairing } = await setupWithRunner(runner);
    try {
      const sourceDir = await createSourceFolder();
      const sourcePath = await writeSourceFile(
        sourceDir,
        "Harbour.md",
        "# Harbour\n\nSpring tides occur twice a month.\n",
      );
      const {
        documents: [sourceDoc],
      } = await core.addDocuments([sourcePath]);
      if (!sourceDoc) throw new Error("Source was not added.");
      await waitForProcessing(core, [sourceDoc.id]);
      await core.assignDocumentGroup(sourceDoc.id, folder.id);

      const mind = await writeNote(
        core,
        folder.id,
        "Conversation check",
        "Spring tides occur twice a month.",
      );
      const first = await core.askInNote({
        mindId: mind.id,
        pairingId: pairing.id,
        words: "Start conversation",
      });
      expect(first.kind).toBe("started");
      if (first.kind !== "started") return;
      await vi.waitFor(async () => {
        const turns = await core.noteConversation(first.conversationId);
        expect(turns.find((t) => t.id === first.turnId)?.outcome).toBe("landed");
      });

      const started = await core.checkItem({
        item: { kind: "note", mindId: mind.id },
        pairingId: pairing.id,
      });
      expect(started).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
      await checkStarted.promise;

      expect((await core.listRunningChecks()).ownAi.some((r) => r.mindId === mind.id)).toBe(true);
      await core.stopItemCheck({ kind: "note", mindId: mind.id });
      expect((await core.listRunningChecks()).ownAi.some((r) => r.mindId === mind.id)).toBe(false);

      releaseCheck.resolve();
    } finally {
      core.close();
    }
  });
});

describe("multi-Note carry preflight, preparing requests, and legacy check Note presses", () => {
  it("carries a surviving Note's Send-now turn through preflight rather than bypassing status/consent", async () => {
    const midRun = deferred<void>();
    const releaseRun = deferred<void>();
    let runs = 0;
    let statusChecks = 0;
    let statusNow: OwnAiStatus = { kind: "ready" };

    const runner: OwnAiRunner = {
      installed: async () => true,
      preflightFresh: async () => false,
      choosesModes: () => false,
      status: async () => {
        statusChecks += 1;
        return statusNow;
      },
      purge: async () => true,
      run: async (request) => {
        runs += 1;
        request.started?.();
        if (runs === 1) {
          midRun.resolve();
          await releaseRun.promise;
        }
        return { kind: "finished", reply: "Done." };
      },
    };

    const { core, folder, pairing } = await setupWithRunner(runner);
    try {
      const noteA = await writeNote(core, folder.id, "Note A", "Alpha line.");
      const noteB = await writeNote(core, folder.id, "Note B", "Beta line.");

      const first = await core.askInNote({
        mindId: noteA.id,
        pairingId: pairing.id,
        words: "Work on Note A",
      });
      expect(first.kind).toBe("started");
      if (first.kind !== "started") return;
      await midRun.promise;

      const queuedB = await core.askInNote({
        mindId: noteB.id,
        pairingId: pairing.id,
        conversationId: first.conversationId,
        words: "Work on Note B",
        intoRunning: true,
        purpose: { kind: "check" },
      });
      expect(queuedB.kind).toBe("sent");
      if (queuedB.kind !== "sent") return;
      await core.sendNowInNote(first.conversationId, queuedB.turnId);

      // Program becomes unavailable before Note A is deleted: Note B must go through preflight and fail, not bypass it.
      const checksBefore = statusChecks;
      statusNow = { kind: "signed-out" };
      await core.deleteMind(noteA.id);
      releaseRun.resolve();

      await vi.waitFor(async () => {
        const turns = await core.noteConversation(first.conversationId);
        const turnB = turns.find((t) => t.id === queuedB.turnId);
        expect(turnB?.outcome).toBe("unsent");
        expect(turnB?.problem).toBe("signed-out");
      });
      expect(statusChecks).toBeGreaterThan(checksBefore);
      expect(runs).toBe(1);
    } finally {
      core.close();
    }
  });

  it("deleting Note A does not abort a surviving Note B request still preparing for the same conversation", async () => {
    const midRun = deferred<void>();
    const releaseRun = deferred<void>();
    const discoveryGate = deferred<void>();
    const discoveryEntered = deferred<void>();
    let holdInstalled = false;
    let failInstalledLeft = 0;

    const runner: OwnAiRunner = {
      installed: async () => {
        if (holdInstalled) {
          holdInstalled = false;
          discoveryEntered.resolve();
          await discoveryGate.promise;
          return false;
        }
        if (failInstalledLeft > 0) {
          failInstalledLeft -= 1;
          return false;
        }
        return true;
      },
      preflightFresh: async () => false,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      run: async (request) => {
        request.started?.();
        if (request.prompt.includes("Work on Note A")) {
          midRun.resolve();
          await releaseRun.promise;
          return { kind: "finished", reply: "Note A done." };
        }
        return { kind: "finished", reply: "Note B landed." };
      },
    };

    const { core, folder } = await setupWithRunner(runner);
    try {
      const { pairing: codex } = await core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [folder.id],
        propose: true,
      });
      const noteA = await writeNote(core, folder.id, "Note A prep", "Alpha.");
      const noteB = await writeNote(core, folder.id, "Note B prep", "Beta.");

      // Run Note A on Codex so Claude Code's `installed` check is still uncached for Note B's discovery.
      const runA = await core.askInNote({
        mindId: noteA.id,
        pairingId: codex.id,
        words: "Work on Note A",
      });
      expect(runA.kind).toBe("started");
      if (runA.kind !== "started") return;
      await midRun.promise;

      // Start an unpinned request on Note B so discoveringByMind holds Note B's next request in `checking`.
      holdInstalled = true;
      failInstalledLeft = 1;
      const discoveryPress = core.askInNote({ mindId: noteB.id, words: "Discover agent" });
      await discoveryEntered.promise;

      const preparingB = core.askInNote({
        mindId: noteB.id,
        pairingId: codex.id,
        conversationId: runA.conversationId,
        words: "Work on Note B in shared conversation",
        intoRunning: true,
      });

      // `askInNote` registers `checking(convId)` and `checking(noteB)` synchronously before its
      // first await (`discoveringByMind.get(noteB)`), so deleting Note A immediately tests the race.
      let preparingSettled = false;
      void preparingB.then(() => {
        preparingSettled = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(preparingSettled).toBe(false);
      await core.deleteMind(noteA.id);
      releaseRun.resolve();
      await vi.waitFor(async () => expect(await core.noteRunningTurns()).toEqual([]));
      discoveryGate.resolve();
      await discoveryPress;

      const resB = await preparingB;
      expect(resB.kind === "started" || resB.kind === "sent").toBe(true);
      if (resB.kind !== "started" && resB.kind !== "sent") return;

      await vi.waitFor(async () => {
        const turnsB = await core.noteTurnsForMind(noteB.id);
        expect(turnsB.find((t) => t.id === resB.turnId)?.outcome).toBe("landed");
      });
    } finally {
      core.close();
    }
  });

  it("deleting a Document aborts a waiting Note-keyed press on its earlier check Note", async () => {
    const firstStarted = deferred<void>();
    const releaseFirst = deferred<void>();
    let runs = 0;

    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      run: async (request) => {
        runs += 1;
        request.started?.();
        if (runs === 1) {
          firstStarted.resolve();
          await releaseFirst.promise;
        }
        return { kind: "finished", reply: "Checked." };
      },
    };

    await buildAgentShim();
    const { core, dataDir } = await startAgentsCore(
      checkingModel({}, []),
      { ownAi: runner },
      { modelSetUp: false },
    );
    core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
    try {
      const folder = await core.createLibraryGroup({ name: "Legacy", description: "" });
      await core.setAgentsEnabled(true);
      const { pairing } = await core.connectAgent({
        name: "Claude Code",
        client: "claude-code",
        folderIds: [folder.id],
        propose: true,
      });

      const sourceDir = await createSourceFolder();
      const sourcePath = await writeSourceFile(
        sourceDir,
        "Source.md",
        "# Source\n\nSpring tides happen twice a month.\n",
      );
      const reportPath = await writeSourceFile(
        sourceDir,
        "LegacyReport.md",
        "Spring tides happen twice a month.\n",
      );
      const { documents } = await core.addDocuments([sourcePath, reportPath]);
      const [sourceDoc, reportDoc] = documents;
      if (!sourceDoc || !reportDoc) throw new Error("Documents not added.");
      await waitForProcessing(core, [sourceDoc.id, reportDoc.id]);
      await core.assignDocumentGroup(sourceDoc.id, folder.id);
      await core.assignDocumentGroup(reportDoc.id, folder.id);

      const checkNote = await core.createMind({ title: "LegacyReport check", folderId: folder.id });
      const client = await connectToMind(core, checkNote.id);
      writeMind(client, [note("Spring tides happen twice a month.")]);
      client.doc.transact(() => {
        writeVerification(client.doc.getMap<unknown>(MIND_SETTINGS_FIELD), {
          documentId: reportDoc.id,
          documentName: reportDoc.name,
          pages: {},
          claims: null,
          comments: false,
        });
      });
      await client.settled();
      await core.closeMind(checkNote.id);

      const db = openDatabase(join(dataDir, DATABASE_FILE));
      try {
        const at = "2026-10-01T12:00:00.000Z";
        db.run(
          `INSERT INTO agent_files (id, title, kind, path, document_id, folder_id, pairing_id, agent,
             created_at, updated_at)
           VALUES ('legacy-file', 'LegacyReport', 'markdown', '/tmp/LegacyReport.md', ?, NULL, ?, 'Claude Code', ?, ?)`,
          [reportDoc.id, pairing.id, at, at],
        );
        db.run(
          `INSERT INTO agent_file_versions (id, file_id, number, content_hash, size, file, agent,
             mind_id, created_at, updated_at)
           VALUES ('legacy-v1', 'legacy-file', 1, ?, 128, 'v1', 'Claude Code', ?, ?, ?)`,
          [reportDoc.contentHash, checkNote.id, at, at],
        );
      } finally {
        db.close();
      }

      const noteItem = { kind: "note", mindId: checkNote.id } as const;
      const first = await core.checkItem({ item: noteItem, pairingId: pairing.id });
      expect(first).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
      await firstStarted.promise;

      // Second Note-keyed press (`again: true`) drains past `presses.inTurn()` and parks inside
      // `goingOn.does()` behind the running check before the Document is deleted.
      const waitingPress = core.checkItem({ item: noteItem, pairingId: pairing.id, again: true });
      let waitingSettled = false;
      void waitingPress.then(() => {
        waitingSettled = true;
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(waitingSettled).toBe(false);

      await core.deleteDocument(reportDoc.id);
      releaseFirst.resolve();

      const second = await waitingPress;
      expect(second).toMatchObject({ kind: "own-ai", start: { kind: "stopped" } });
      expect(runs).toBe(1);
    } finally {
      core.close();
    }
  });

  it("preserves the updated contentHash when a file check is stopped after re-reading a changed file", async () => {
    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      purge: async () => true,
      run: async () => ({ kind: "finished", reply: "Checked." }),
    };

    const { core, folder, pairing } = await setupWithRunner(runner);
    try {
      const sourceDir = await createSourceFolder();
      const sourcePath = await writeSourceFile(
        sourceDir,
        "HarbourFacts.md",
        "# Harbour\n\nSpring tides happen twice a month.\n",
      );
      const reportPath = await writeSourceFile(
        sourceDir,
        "ChangedReport.md",
        "Spring tides happen twice a month.\n",
      );
      const { documents } = await core.addDocuments([sourcePath, reportPath]);
      const [sourceDoc, reportDoc] = documents;
      if (!sourceDoc || !reportDoc) throw new Error("Documents not added.");
      await waitForProcessing(core, [sourceDoc.id, reportDoc.id]);
      await core.assignDocumentGroup(sourceDoc.id, folder.id);
      await core.assignDocumentGroup(reportDoc.id, folder.id);

      const originalHash = reportDoc.contentHash;
      // Modify the file on disk so `checkFile`'s `readAgain` produces a new contentHash (`h2`).
      await writeSourceFile(
        sourceDir,
        "ChangedReport.md",
        "Spring tides happen twice a month, and neap tides follow.\n",
      );

      // Stop synchronously inside `makeCheck` as soon as the check doc for the updated hash `h2`
      // is created, hitting the early post-makeCheck cancellation return in `checkFile`.
      const updatedHash = deferred<string>();
      const offChanged = core.on("checkDoc.changed", (changed) => {
        if (
          changed.of.kind === "file" &&
          changed.of.documentId === reportDoc.id &&
          changed.of.contentHash !== originalHash
        ) {
          offChanged();
          updatedHash.resolve(changed.of.contentHash);
          void core.stopItemCheck({ kind: "file", documentId: reportDoc.id });
        }
      });

      const started = await core.checkItem({
        item: { kind: "file", documentId: reportDoc.id, contentHash: originalHash },
        pairingId: pairing.id,
      });
      const newHash = await updatedHash.promise;
      expect(newHash).not.toBe(originalHash);
      expect(started).toMatchObject({
        kind: "own-ai",
        start: { kind: "stopped" },
        contentHash: newHash,
      });
    } finally {
      core.close();
    }
  });
});
