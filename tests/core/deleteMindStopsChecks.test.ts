import { describe, expect, it } from "vitest";
import type { OwnAiRunner, OwnAiStatus } from "../../src/core/adapters";
import { storedCheck } from "../../src/shared/claimChecks";
import { buildAgentShim, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { createSourceFolder, waitForProcessing, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { note, readMind, writeMind } from "../helpers/minds";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function setupCoreWithRunner(runner: OwnAiRunner) {
  await buildAgentShim();
  const { core } = await startAgentsCore(
    checkingModel({}, []),
    { ownAi: runner },
    { modelSetUp: false },
  );
  core.on("consent.requested", (req) => void core.respondToConsent(req.requestId, true));
  const folder = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.setAgentsEnabled(true);
  await core.connectAgent({
    name: "Qwen Code",
    client: "qwen-code",
    folderIds: [folder.id],
    propose: false,
  });
  const mind = await core.createMind({ title: "Tide log", folderId: folder.id });
  const client = await connectToMind(core, mind.id);
  writeMind(client, [note("Station 114 logged 124 high tides in March.")]);
  await client.settled();
  await core.closeMind(mind.id);
  return { core, folder, mind };
}

describe("deleting a Note stops its starting or running checks", () => {
  it("deleteMind while own-AI check is deciding stops cleanly without NotFoundError", async () => {
    const statusGate = deferred<OwnAiStatus>();
    const statusStarted = deferred<void>();
    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => {
        statusStarted.resolve();
        return statusGate.promise;
      },
      run: async () => ({ kind: "finished", reply: "" }),
      purge: async () => true,
    };
    const { core, mind } = await setupCoreWithRunner(runner);
    try {
      const checking = core.checkItem({ item: { kind: "note", mindId: mind.id } });
      await statusStarted.promise;

      await core.deleteMind(mind.id);
      statusGate.resolve({ kind: "ready" });

      const started = await checking;
      expect(started).toEqual({
        kind: "own-ai",
        targetId: mind.id,
        start: { kind: "stopped" },
      });
      expect(await core.listRunningChecks()).toEqual({ builtIn: [], ownAi: [] });
    } finally {
      core.close();
    }
  });

  it("batch deleteAgain while own-AI check is deciding stops cleanly without NotFoundError", async () => {
    const statusGate = deferred<OwnAiStatus>();
    const statusStarted = deferred<void>();
    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => {
        statusStarted.resolve();
        return statusGate.promise;
      },
      run: async () => ({ kind: "finished", reply: "" }),
      purge: async () => true,
    };
    const { core, mind } = await setupCoreWithRunner(runner);
    try {
      const checking = core.checkItem({ item: { kind: "note", mindId: mind.id } });
      await statusStarted.promise;

      await core.deleteAgain([{ kind: "mind", id: mind.id, deletedAt: new Date().toISOString() }]);
      statusGate.resolve({ kind: "ready" });

      const started = await checking;
      expect(started).toEqual({
        kind: "own-ai",
        targetId: mind.id,
        start: { kind: "stopped" },
      });
      expect(await core.listRunningChecks()).toEqual({ builtIn: [], ownAi: [] });
    } finally {
      core.close();
    }
  });

  it("deleting a Note during a running check and restoring it keeps earlier marks with no check running", async () => {
    const statusGate = deferred<OwnAiStatus>();
    const statusStarted = deferred<void>();
    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => {
        statusStarted.resolve();
        return statusGate.promise;
      },
      run: async () => ({ kind: "finished", reply: "" }),
      purge: async () => true,
    };
    const { core, mind } = await setupCoreWithRunner(runner);
    try {
      const priorMark = storedCheck({
        id: "chk-prior",
        request: "req-prior",
        action: "check-against-documents",
        state: "supported",
        text: "Station 114 logged 124 high tides in March.",
        scope: { folderId: null, widened: false },
        evidence: null,
        says: null,
        unsupported: null,
        calculation: null,
        reason: null,
        detail: null,
        providerId: null,
        modelId: null,
        citedCaseUnchecked: false,
        citedCaseFound: false,
        versions: [],
        excluded: [],
        checkedAt: "2026-12-27T00:00:00.000Z",
      });
      const before = await connectToMind(core, mind.id);
      writeMind(before, [
        {
          type: "paragraph",
          attrs: { id: "p-prior" },
          content: [
            {
              type: "text",
              text: "Station 114 logged 124 high tides in March.",
              marks: [{ type: "claimCheck", attrs: priorMark }],
            },
          ],
        },
      ]);
      await before.settled();
      await core.closeMind(mind.id);

      const checking = core.checkItem({ item: { kind: "note", mindId: mind.id }, again: true });
      await statusStarted.promise;

      await core.deleteMind(mind.id);
      statusGate.resolve({ kind: "ready" });
      await expect(checking).resolves.toEqual({
        kind: "own-ai",
        targetId: mind.id,
        start: { kind: "stopped" },
      });

      await core.restore([{ kind: "mind", id: mind.id }]);
      const [state] = await core.checkStates([{ kind: "note", mindId: mind.id }]);
      expect(state?.kind).not.toBe("checking");
      expect(await core.listRunningChecks()).toEqual({ builtIn: [], ownAi: [] });

      const after = await connectToMind(core, mind.id);
      try {
        const doc = readMind(after);
        let found: { id?: string; state?: string } | null = null;
        doc.descendants((node) => {
          for (const mark of node.marks) {
            if (mark.type.name === "claimCheck") {
              found = mark.attrs as { id?: string; state?: string };
            }
          }
        });
        expect(found).toMatchObject({ id: "chk-prior", state: "supported" });
      } finally {
        await core.closeMind(mind.id);
      }
    } finally {
      core.close();
    }
  });

  it("deleting a Note while an own-AI check is running aborts the run and restores without running check", async () => {
    const runStarted = deferred<void>();
    const releaseExit = deferred<void>();
    let aborted = false;
    const runner: OwnAiRunner = {
      installed: async () => true,
      choosesModes: () => false,
      status: async () => ({ kind: "ready" }),
      run: async (request) => {
        request.started?.();
        runStarted.resolve();
        await new Promise<void>((resolve) => {
          request.signal.addEventListener(
            "abort",
            () => {
              aborted = true;
              resolve();
            },
            { once: true },
          );
        });
        await releaseExit.promise;
        return { kind: "failed", reason: "other" };
      },
      purge: async () => true,
    };
    const { core, folder, mind } = await setupCoreWithRunner(runner);
    try {
      const sourceDir = await createSourceFolder();
      const docPath = await writeSourceFile(
        sourceDir,
        "tides.txt",
        "Station 114 logged 124 high tides in March.",
      );
      const { documents } = await core.addDocuments([docPath], { groupId: folder.id });
      await waitForProcessing(
        core,
        documents.map((doc) => doc.id),
      );

      const started = await core.checkItem({ item: { kind: "note", mindId: mind.id } });
      expect(started).toMatchObject({ kind: "own-ai", start: { kind: "started" } });
      await runStarted.promise;

      await core.deleteMind(mind.id);
      expect(aborted).toBe(true);
      expect(await core.listRunningChecks()).toEqual({ builtIn: [], ownAi: [] });

      // Even before the stopped process finishes exiting, restoring shows no check as running.
      await core.restore([{ kind: "mind", id: mind.id }]);
      const [state] = await core.checkStates([{ kind: "note", mindId: mind.id }]);
      expect(state?.kind).not.toBe("checking");
      expect(await core.listRunningChecks()).toEqual({ builtIn: [], ownAi: [] });

      releaseExit.resolve();
    } finally {
      releaseExit.resolve();
      core.close();
    }
  });
});
