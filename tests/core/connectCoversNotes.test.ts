import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALL_SHARED_ID, DATABASE_FILE, type NoteTurnEvent } from "../../src/core";
import type { OwnAiClient, OwnAiRunner } from "../../src/core/adapters";
import { HOSTED_CHECK_SENDS, HOSTED_CLIENTS } from "../../src/core/agents";
import { enrichOurToolAction } from "../../src/core/agents/ourToolAskTarget";
import { openDatabase } from "../../src/core/storage";
import { agentsAdapter, buildAgentShim } from "../helpers/agents";
import { createTempDataFolder, startCore } from "../helpers/core";
import { addAndProcess, createSourceFolder, writeSourceFile } from "../helpers/documents";

function fakeRunner() {
  const runs: { client: OwnAiClient; prompt: string }[] = [];
  const adapter: OwnAiRunner = {
    choosesModes: (client) => client === "claude-code" || client === "antigravity",
    installed: async () => true,
    preflightFresh: async () => true,
    status: async () => ({ kind: "ready" }),
    run: async (request) => {
      runs.push({ client: request.client, prompt: request.prompt });
      return { kind: "finished", reply: `Answered by ${request.client}.` };
    },
    purge: async () => true,
  };
  return { adapter, runs };
}

async function createEnv() {
  const dataDir = await createTempDataFolder();
  const home = await createTempDataFolder();
  const applications = await createTempDataFolder();
  const commands = await createTempDataFolder();
  const tempDir = await createTempDataFolder();
  const shim = await buildAgentShim();
  const run = fakeRunner();

  const adapter = await agentsAdapter(dataDir);
  const start = () =>
    startCore(dataDir, {
      paths: { dataDir, home, documents: join(dataDir, "Documents"), tempDir },
      ownAi: run.adapter,
      agents: {
        ...adapter,
        shimScript: shim,
        applications: [applications],
        commandFolders: async () => [commands],
        openLink: async () => undefined,
      },
    });

  const core = start();
  const sources = await createSourceFolder();
  const [doc] = await addAndProcess(core, [
    await writeSourceFile(sources, "Harbour.md", "The ferry carried 212,000 riders.\n"),
  ]);
  if (!doc) throw new Error("Missing fixture Document");
  const shared = await core.createLibraryGroup({ name: "Shared", description: "" });
  const unshared = await core.createLibraryGroup({ name: "Private", description: "" });
  await core.assignDocumentGroup(doc.id, shared.id);
  const note = await core.createMind({ title: "Harbour review", folderId: shared.id });
  const otherNote = await core.createMind({ title: "Private memo", folderId: unshared.id });

  const turns: NoteTurnEvent[] = [];
  const consents: { flowId: string; serviceId: string; requestId: string }[] = [];
  core.on("agents.noteTurn", (event) => turns.push(event));
  core.on("consent.requested", (req) => {
    consents.push({
      flowId: req.flow.id,
      serviceId: req.flow.service.id,
      requestId: req.requestId,
    });
  });

  const waitEnded = async (count: number) => {
    await expect
      .poll(() => turns.filter((each) => each.state !== "working").length, { timeout: 5_000 })
      .toBeGreaterThanOrEqual(count);
  };

  return { core, start, dataDir, doc, shared, unshared, note, otherNote, run, consents, waitEnded };
}

describe("connecting any note-conversation AI covers its use in Notes (#4850)", () => {
  it("grants both agents and hosted-agents with nothing held back for every client in HOSTED_CLIENTS and sends the first Note request with zero consent dialogs", async () => {
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      let expectedRuns = 0;

      for (const client of HOSTED_CLIENTS) {
        const { pairing } =
          client === "custom-acp"
            ? await env.core.connectAgent({
                name: "Custom ACP",
                client: "custom-acp",
                folderIds: [ALL_SHARED_ID],
                propose: true,
              })
            : await env.core.connectAgent({
                name: client,
                client,
                folderIds: [ALL_SHARED_ID],
                propose: true,
              });

        const flows = await env.core.listDataFlows();
        const agentsFlow = flows.find(
          ({ flow }) => flow.id === "agents" && flow.service.id === `agent:${pairing.id}`,
        );
        const hostedFlow = flows.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === `agent:${pairing.id}`,
        );
        expect(agentsFlow?.consent, `${client} agents`).toBe("accepted");
        expect(hostedFlow?.consent, `${client} hosted-agents`).toBe("accepted");
        expect(hostedFlow?.added, `${client} hosted-agents added`).toBeUndefined();

        const started = await env.core.askInNote({
          mindId: env.note.id,
          words: `Hello ${client}`,
          pairingId: pairing.id,
        });
        expect(started.kind, `${client} askInNote`).toBe("started");
        expectedRuns += 1;
        await env.waitEnded(expectedRuns);
      }

      expect(env.consents).toEqual([]);
      expect(env.run.runs).toHaveLength(HOSTED_CLIENTS.length);
    } finally {
      env.core.close();
    }
  });

  it("lists both flows in Settings > Privacy, revokes each independently, respects revocation on next request, and treats reconnecting as a new choice", async () => {
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.setUpAgent({
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const serviceId = `agent:${pairing.id}`;

      // Revoking hosted-agents leaves agents accepted; taken back stays taken back and never sends.
      await env.core.revokeConsent("hosted-agents", serviceId);
      const afterRevokeHosted = await env.core.listDataFlows();
      expect(
        afterRevokeHosted.find(({ flow }) => flow.id === "agents" && flow.service.id === serviceId)
          ?.consent,
      ).toBe("accepted");
      expect(
        afterRevokeHosted.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
        ),
      ).toMatchObject({ consent: "not-asked", takenBack: true });

      const denied = await env.core.askInNote({
        mindId: env.note.id,
        words: "Should not send after take-back",
        pairingId: pairing.id,
      });
      expect(denied.kind).not.toBe("started");
      expect(env.run.runs).toHaveLength(0);

      // Reconnecting the same AI is a new choice and re-accepts hosted-agents.
      const again = await env.core.setUpAgent({
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      expect(again.pairing.id).toBe(pairing.id);
      const afterReconnect = await env.core.listDataFlows();
      expect(
        afterReconnect.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
        )?.consent,
      ).toBe("accepted");

      // Revoking agents leaves hosted-agents accepted.
      await env.core.revokeConsent("agents", serviceId);
      const afterRevokeAgents = await env.core.listDataFlows();
      expect(
        afterRevokeAgents.find(({ flow }) => flow.id === "agents" && flow.service.id === serviceId)
          ?.consent,
      ).toBe("not-asked");
      expect(
        afterRevokeAgents.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === serviceId,
        )?.consent,
      ).toBe("accepted");
    } finally {
      env.core.close();
    }
  });

  it("never widens pre-change connections (missing hosted-agents row or Check-only Codex) on reopen and still asks once", async () => {
    const env = await createEnv();
    let reopened: ReturnType<typeof env.start> | null = null;
    try {
      await env.core.setAgentsEnabled(true);
      const { pairing: agy } = await env.core.connectAgent({
        name: "Antigravity",
        client: "antigravity",
        folderIds: [ALL_SHARED_ID],
      });
      const { pairing: codex } = await env.core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [ALL_SHARED_ID],
      });
      env.core.close();

      // Simulate pre-#4850 database state: Antigravity without hosted-agents, Codex with Check-only.
      const db = openDatabase(join(env.dataDir, DATABASE_FILE));
      try {
        db.run("DELETE FROM data_flow_consents WHERE flow = 'hosted-agents' AND service_id = ?", [
          `agent:${agy.id}`,
        ]);
        db.run(
          "UPDATE data_flow_consents SET data_kinds = ? WHERE flow = 'hosted-agents' AND service_id = ?",
          [JSON.stringify(HOSTED_CHECK_SENDS), `agent:${codex.id}`],
        );
      } finally {
        db.close();
      }

      reopened = env.start();
      const flows = await reopened.listDataFlows();
      expect(
        flows.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === `agent:${agy.id}`,
        )?.consent,
      ).toBe("not-asked");
      expect(
        flows.find(
          ({ flow }) => flow.id === "hosted-agents" && flow.service.id === `agent:${codex.id}`,
        ),
      ).toMatchObject({
        consent: "not-asked",
        added: ["note-requests", "selection", "own-ai-context"],
      });

      const asked: string[] = [];
      reopened.on("consent.requested", (req) => {
        asked.push(`${req.flow.id}:${req.flow.service.id}`);
        void reopened?.respondToConsent(req.requestId, false);
      });
      const agyAsk = await reopened.askInNote({
        mindId: env.note.id,
        words: "Pre-change Antigravity",
        pairingId: agy.id,
      });
      const codexAsk = await reopened.askInNote({
        mindId: env.note.id,
        words: "Pre-change Codex",
        pairingId: codex.id,
      });
      expect(agyAsk.kind).not.toBe("started");
      expect(codexAsk.kind).not.toBe("started");
      expect(asked).toContain(`hosted-agents:agent:${agy.id}`);
      expect(asked).toContain(`hosted-agents:agent:${codex.id}`);
      expect(env.run.runs).toHaveLength(0);
    } finally {
      reopened?.close();
    }
  });

  it("keeps Folder scope, read-only limits, and Local mode enforcement after connecting", async () => {
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.connectAgent({
        name: "Codex",
        client: "codex",
        folderIds: [env.shared.id],
        propose: false,
      });
      expect(pairing.folderIds).toEqual([env.shared.id]);
      expect(pairing.propose).toBe(false);

      // Asking in an unshared Folder refuses and runs nothing.
      await expect(
        env.core.askInNote({
          mindId: env.otherNote.id,
          words: "Read private memo",
          pairingId: pairing.id,
        }),
      ).rejects.toThrow();
      expect(env.run.runs).toHaveLength(0);

      // Local mode refuses even in the shared Folder.
      await env.core.setLocalOnly(true);
      await expect(
        env.core.askInNote({
          mindId: env.note.id,
          words: "Blocked in local mode",
          pairingId: pairing.id,
        }),
      ).rejects.toThrow();
      expect(env.run.runs).toHaveLength(0);
    } finally {
      env.core.close();
    }
  });

  it("leaves no agreement behind when Undo reverses a first-time connect", async () => {
    const env = await createEnv();
    try {
      await env.core.setAgentsEnabled(true);
      const { pairing } = await env.core.setUpAgent({
        client: "codex",
        folderIds: [ALL_SHARED_ID],
        propose: true,
      });
      const serviceId = `agent:${pairing.id}`;
      expect(
        (await env.core.listDataFlows()).some(
          ({ flow, consent }) =>
            flow.id === "hosted-agents" && flow.service.id === serviceId && consent === "accepted",
        ),
      ).toBe(true);

      await env.core.undoAgentSetup(pairing.id);
      const flowsAfterUndo = await env.core.listDataFlows();
      expect(flowsAfterUndo.filter(({ flow }) => flow.service.id === serviceId)).toEqual([]);
      expect((await env.core.getAgents()).pairings).toEqual([]);
    } finally {
      env.core.close();
    }
  });

  it("resolves ourTool targets for current note, another note, new note, document, and ignores lookalikes", () => {
    const ctx = {
      currentMindId: "note-front",
      titleOf: (id: string) =>
        id === "note-front" ? "Current draft" : id === "note-other" ? "Harbour review" : "",
      documentNameOf: (id: string) => (id === "doc-1" ? "Q3 Report.pdf" : ""),
    };

    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "read_mind",
          server: "incarnamind_note",
          input: [{ name: "mindId", value: "note-front" }],
          ourTool: { tool: "read_mind" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "read_mind", thisNote: true });

    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "propose_changes",
          server: "incarnamind_note",
          input: [{ name: "mindId", value: "note-other" }],
          ourTool: { tool: "propose_changes" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "propose_changes", target: "Harbour review" });

    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "create_mind",
          server: "incarnamind_note",
          input: [{ name: "title", value: "Weekly summary" }],
          ourTool: { tool: "create_mind" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "create_mind", target: "Weekly summary" });

    expect(
      enrichOurToolAction(
        {
          kind: "tool",
          value: "read_passages",
          server: "incarnamind_note",
          input: [{ name: "documentId", value: "doc-1" }],
          ourTool: { tool: "read_passages" },
        },
        ctx,
      ).ourTool,
    ).toEqual({ tool: "read_passages", target: "Q3 Report.pdf" });

    const lookalike = {
      kind: "tool" as const,
      value: "read_mind",
      server: "other_server",
      input: [{ name: "mindId", value: "note-front" }],
    };
    expect(enrichOurToolAction(lookalike, ctx)).toBe(lookalike);
  });
});
