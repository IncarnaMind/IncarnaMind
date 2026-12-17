import { beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { buildAcceptProposalsUpdate } from "../../eval/ownAiLive/noteInspect";
import type { OwnAiRunner } from "../../src/core/adapters";
import type { AgentCheckTask } from "../../src/core/agents/access";
import { type AgentLaunch, MIND_CONTENT_FIELD, type NoteTurnEvent } from "../../src/core/api";
import { mindCheckOf } from "../../src/shared/mindCheck";
import { pendingProposals, resolveProposals } from "../../src/shared/proposals";
import { buildAgentShim, connectLegacyAgent, startAgentsCore } from "../helpers/agents";
import { checkingModel } from "../helpers/checks";
import { fileCitation, filesFolderOf, ownAiWithFiles } from "../helpers/conversationFilesOn";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";
import { connectToMind } from "../helpers/mindClient";
import { editMind, note, readMind, writeMind } from "../helpers/minds";
import { noteCheckView } from "../helpers/noteCheckView";

type RunRequest = Parameters<OwnAiRunner["run"]>[0];
type RunEnd = Awaited<ReturnType<OwnAiRunner["run"]>>;
type Agent = Awaited<ReturnType<typeof connectLegacyAgent>>;

const structured = <T>(result: Awaited<ReturnType<Agent["callTool"]>>): T =>
  (result as { structuredContent?: T }).structuredContent as T;

const extractPreloadedOffer = (prompt: string): AgentCheckTask | null => {
  const match = prompt.match(/<preloaded-check-data>\n([\s\S]*?)\n<\/preloaded-check-data>/);
  if (!match?.[1]) return null;
  return JSON.parse(match[1]) as AgentCheckTask;
};

function gate() {
  let openGate: (() => void) | null = null;
  const shut = new Promise<void>((resolve) => {
    openGate = resolve;
  });
  let hit: (() => void) | null = null;
  const at = new Promise<void>((resolve) => {
    hit = resolve;
  });
  return {
    at,
    shut,
    reached: () => hit?.(),
    open: () => openGate?.(),
  };
}

beforeAll(async () => {
  await buildAgentShim();
});

async function setupPostLanded(
  act: (agent: Agent, request: RunRequest) => Promise<RunEnd>,
  initialParagraphs?: readonly string[],
  conversationFiles = false,
) {
  const runs: RunRequest[] = [];
  let runError: unknown = null;
  const adapter: OwnAiRunner = {
    installed: async () => true,
    status: async () => ({ kind: "ready" }),
    choosesModes: () => false,
    async purge() {
      return true;
    },
    async run(request) {
      runs.push(request);
      request.started?.();
      try {
        return await act(await connectLegacyAgent(request.server as AgentLaunch), request);
      } catch (error) {
        runError = error;
        throw error;
      }
    },
  };
  const { core, log } = await startAgentsCore(
    checkingModel({}, []),
    await ownAiWithFiles(adapter, conversationFiles),
    { modelSetUp: false },
  );
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(
      sources,
      "Northwind-Q3-2026.md",
      "# Northwind Q3 2026\n\nNorthwind Logistics reported Q3 2026 revenue of $48.2 million. Operating margin reached 18.4% across twelve hubs.\n",
    ),
  ]);
  if (!doc) throw new Error("Expected indexed document");
  const group = await core.createLibraryGroup({ name: "Harbour", description: "" });
  await core.assignDocumentGroup(doc.id, group.id);
  await core.setAgentsEnabled(true);
  const paired = await core.connectAgent({
    name: "antigravity",
    client: "antigravity",
    folderIds: [group.id],
    propose: true,
  });
  const offConsent = core.on("consent.requested", (request) => {
    void core.respondToConsent(request.requestId, true);
  });
  onTestFinished(() => offConsent());
  const mind = await core.createMind({ title: "Q3 Notes", folderId: group.id });
  const mindClient = await connectToMind(core, mind.id);
  if (initialParagraphs) {
    writeMind(
      mindClient,
      initialParagraphs.map((text) => note(text)),
    );
    await mindClient.settled();
  }

  const events: NoteTurnEvent[] = [];
  let doneCount = 0;
  let resolveDone: (() => void) | null = null;
  const off = core.on("agents.noteTurn", (event) => {
    events.push(event);
    if (event.state !== "working") {
      doneCount += 1;
      resolveDone?.();
    }
  });
  onTestFinished(() => off());

  const waitDone = async (target: number) => {
    while (doneCount < target) {
      await new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
    }
    if (runError) throw runError;
    const ended = events.filter((event) => event.state !== "working");
    if (ended[target - 1]?.state !== "landed") {
      throw new Error(
        `Expected landed, got ${JSON.stringify(ended[target - 1])}; logs=${log.lines.join(" | ")}`,
      );
    }
  };

  return {
    core,
    mindId: mind.id,
    mindClient,
    folderId: group.id,
    pairingId: paired.pairing.id,
    runs,
    events,
    waitDone,
  };
}

describe("User actions while closing turn runs after landed working line (#4213)", () => {
  it.each([false, true])(
    "supports accepting and rejecting waiting changes in the Note during the closing turn (conversation files %s)",
    async (files) => {
      const closingGate = gate();
      const landedSeen = gate();

      const { core, mindId, mindClient, folderId, pairingId, waitDone } = await setupPostLanded(
        async (agent) => {
          let handleSuffix = "";
          if (!files) {
            const readRes = await agent.callTool({
              name: "read_passages",
              arguments: { folderId, part: 1, cited: true },
            });
            const handle = JSON.stringify(readRes).match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
            expect(handle).toBeTruthy();
            handleSuffix = ` ${handle}`;
          }
          const current = structured<{ version: string }>(
            await agent.callTool({ name: "read_mind", arguments: { mindId, named: true } }),
          );
          // Propose two changes: one to accept, one to reject while the closing turn is still running.
          const proposed = structured<Record<string, unknown>>(
            await agent.callTool({
              name: "propose_changes",
              arguments: {
                mindId,
                version: current.version,
                changes: [
                  {
                    paragraph: "¶1",
                    text: `Northwind Logistics reported Q3 2026 revenue of $48.2 million${handleSuffix}.`,
                  },
                  {
                    paragraph: "¶2",
                    text: `Operating margin reached 18.4% across twelve hubs${handleSuffix}.`,
                  },
                ],
              },
            }),
          );
          expect(proposed.status).toBe("applied");
          await closingGate.shut;
          return { kind: "finished", reply: "Updated both paragraphs." };
        },
        [
          "Original first paragraph written by the user.",
          "Original second paragraph written by the user.",
          "Original third paragraph kept unchanged for context.",
          "Original fourth paragraph kept unchanged for context.",
          "Original fifth paragraph kept unchanged for context.",
        ],
        files,
      );

      const off = core.on("agents.noteTurn", (event) => {
        if (
          event.state === "working" &&
          event.doing?.kind === "landed" &&
          event.doing.what === "written"
        ) {
          landedSeen.reached();
        }
      });
      onTestFinished(() => off());

      await core.askInNote({ mindId, pairingId, words: "Update both paragraphs." });
      await landedSeen.at;
      await mindClient.settled();

      // While closing turn is still running, accept proposal 1 and reject proposal 2 directly in Yjs.
      const blocks = mindClient.doc.getXmlFragment(MIND_CONTENT_FIELD);
      const pending = pendingProposals(blocks);
      expect(pending.length).toBeGreaterThanOrEqual(2);
      const firstId = pending[0]?.id;
      const restIds = new Set(pending.slice(1).map((p) => p.id));
      mindClient.doc.transact(() => {
        resolveProposals(blocks, (ref) => ref.id === firstId, "accept");
        resolveProposals(blocks, (ref) => restIds.has(ref.id), "reject");
      });
      await mindClient.settled();
      expect(pendingProposals(blocks)).toHaveLength(0);

      // Release closing turn and confirm both resolutions hold after turn end.
      closingGate.open();
      await waitDone(1);
      await mindClient.settled();

      const text = readMind(mindClient).textBetween(0, readMind(mindClient).content.size, "\n");
      expect(text).toContain("Northwind Logistics reported Q3 2026 revenue of $48.2 million");
      expect(text).toContain("Original second paragraph written by the user.");
      expect(text).not.toContain("Operating margin reached 18.4%");
    },
  );

  it.each([false, true])(
    "supports typing in the Note during the closing turn after both a landed write and a landed Check (conversation files %s)",
    async (files) => {
      const writeClosing = gate();
      const checkClosing = gate();
      const writeLanded = gate();
      const checkLanded = gate();

      const { core, mindId, mindClient, folderId, pairingId, waitDone } = await setupPostLanded(
        async (agent, request) => {
          const folder = filesFolderOf(request);
          const offer = extractPreloadedOffer(request.prompt);
          if (offer) {
            const cite = folder
              ? await fileCitation(
                  folder,
                  "Northwind Logistics reported Q3 2026 revenue of $48.2 million.",
                )
              : JSON.stringify(
                  await agent.callTool({
                    name: "read_passages",
                    arguments: { folderId, part: 1, cited: true },
                  }),
                ).match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: offer.task,
                results: offer.sentences.map((s) => ({
                  n: s.n,
                  verdict: "supported",
                  cites: s.cited?.length ? s.cited : cite ? [cite] : [],
                })),
              },
            });
            await checkClosing.shut;
            return { kind: "finished", reply: "All checked." };
          }
          let handleSuffix = "";
          if (!files) {
            const readRes = await agent.callTool({
              name: "read_passages",
              arguments: { folderId, part: 1, cited: true },
            });
            const handle = JSON.stringify(readRes).match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
            handleSuffix = ` ${handle}`;
          }
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              request: "Add summary",
              changes: [
                {
                  paragraph: "¶0+",
                  text: `Northwind Logistics reported Q3 2026 revenue of $48.2 million${handleSuffix}.`,
                },
              ],
            },
          });
          await writeClosing.shut;
          return { kind: "finished", reply: "Summary written." };
        },
        undefined,
        files,
      );

      const off = core.on("agents.noteTurn", (event) => {
        if (event.state === "working" && event.doing?.kind === "landed") {
          if (event.doing.what === "written") writeLanded.reached();
          if (event.doing.what === "checked") checkLanded.reached();
        }
      });
      onTestFinished(() => off());

      // Turn 1: write lands -> accept immediately (as ownAiInNote now does on landed write) -> User types during closing turn.
      await core.askInNote({ mindId, pairingId, words: "Write a 1-line summary into this note." });
      await writeLanded.at;
      const snap = (await core.readMindContents([mindId]))[0];
      if (snap) {
        const update = buildAcceptProposalsUpdate(snap);
        if (update) await core.applyMindUpdate(mindId, update);
      }
      await mindClient.settled();
      editMind(mindClient, (blocks) => [...blocks, note("User note typed after write landed.")]);
      await mindClient.settled();
      writeClosing.open();
      await waitDone(1);

      // Turn 2: Check lands -> User types during closing turn -> Check marks and User typing both survive.
      await core.askInNote({ mindId, pairingId, words: "Check this note against the documents." });
      await checkLanded.at;
      editMind(mindClient, (blocks) => [...blocks, note("User note typed after check landed.")]);
      await mindClient.settled();
      checkClosing.open();
      await waitDone(2);
      await mindClient.settled();

      const text = readMind(mindClient).textBetween(0, readMind(mindClient).content.size, "\n");
      expect(text).toContain("User note typed after write landed.");
      expect(text).toContain("User note typed after check landed.");
      const check = mindCheckOf(mindClient.doc);
      expect(check).not.toBeNull();
      const view = await noteCheckView(core, mindId);
      view.client.doc.destroy();
      expect(view.health.supported).toBeGreaterThanOrEqual(1);
    },
  );

  it.each([false, true])(
    "queues the next request during the closing turn without error and checks Turn 1's landed write with cited Passages (conversation files %s)",
    async (files) => {
      const writeClosing = gate();
      const writeLanded = gate();
      let secondTurnOffer: AgentCheckTask | null = null;
      const secondTurnTools: string[] = [];

      const { core, mindId, mindClient, folderId, pairingId, waitDone } = await setupPostLanded(
        async (agent, request) => {
          const folder = filesFolderOf(request);
          const offer = extractPreloadedOffer(request.prompt);
          if (offer) {
            secondTurnOffer = offer;
            secondTurnTools.push("report_check");
            const fallbackCite = folder
              ? await fileCitation(
                  folder,
                  "Northwind Logistics reported Q3 2026 revenue of $48.2 million.",
                )
              : null;
            await agent.callTool({
              name: "report_check",
              arguments: {
                mindId,
                task: offer.task,
                results: offer.sentences.map((s) => ({
                  n: s.n,
                  verdict: "supported",
                  cites: s.cited?.length ? s.cited : fallbackCite ? [fallbackCite] : [],
                })),
              },
            });
            return { kind: "finished", reply: "Checked queued turn." };
          }
          let handleSuffix = "";
          if (!files) {
            const readRes = await agent.callTool({
              name: "read_passages",
              arguments: { folderId, part: 1, cited: true },
            });
            const handle = JSON.stringify(readRes).match(/\[:[A-Za-z0-9_.:-]+\]/)?.[0];
            handleSuffix = ` ${handle}`;
          }
          await agent.callTool({
            name: "propose_changes",
            arguments: {
              mindId,
              request: "Add cited summary",
              changes: [
                {
                  paragraph: "¶0+",
                  text: `Northwind Logistics reported Q3 2026 revenue of $48.2 million${handleSuffix}.`,
                },
              ],
            },
          });
          await writeClosing.shut;
          return { kind: "finished", reply: "Summary written." };
        },
        undefined,
        files,
      );

      let convId = "";
      const off = core.on("agents.noteTurn", (event) => {
        convId = event.conversationId;
        if (
          event.state === "working" &&
          event.doing?.kind === "landed" &&
          event.doing.what === "written"
        ) {
          writeLanded.reached();
        }
      });
      onTestFinished(() => off());

      const start1 = await core.askInNote({
        mindId,
        pairingId,
        words: "Write a 1-line summary into this note.",
      });
      expect(start1).toMatchObject({ kind: "started" });
      await writeLanded.at;

      // Renderer accepts Turn 1's landed write immediately during the closing turn (via applyLanded),
      // and the User queues "Check this note" while the closing turn is still running.
      const snap = (await core.readMindContents([mindId]))[0];
      if (snap) {
        const update = buildAcceptProposalsUpdate(snap);
        if (update) await core.applyMindUpdate(mindId, update);
      }
      const start2 = await core.askInNote({
        mindId,
        pairingId,
        conversationId: convId,
        words: "Check this note against the documents.",
        intoRunning: true,
      });
      expect(start2).toMatchObject({ kind: "sent" });

      writeClosing.open();
      await waitDone(2);
      await mindClient.settled();

      // Queued Turn 2 saw Turn 1's written sentence, received its cited Passage in the offer, and marked it supported.
      expect(secondTurnOffer).not.toBeNull();
      expect((secondTurnOffer as unknown as AgentCheckTask).sentences.length).toBe(1);
      expect((secondTurnOffer as unknown as AgentCheckTask).passages?.length).toBe(1);
      expect(secondTurnTools).toEqual(["report_check"]);
      const check = mindCheckOf(mindClient.doc);
      expect(check).not.toBeNull();
      expect(check?.unchecked).toBeUndefined();
      const view = await noteCheckView(core, mindId);
      view.client.doc.destroy();
      expect(view.health.supported).toBe(1);
    },
  );
});
